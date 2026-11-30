# Feature map

Where each feature lives: code, CLI, model tools and storage.

## Crates

| crate | role |
|---|---|
| `agent` | CLI and composition root: `serve`, `chat`, `update`, `launcher`, configuration commands |
| `harness` | chat harness, tasks, sessions, prompts, messenger tools, calendar, watches, secrets, utility model |
| `memory` | chat memory: append-only messages, summary tree, views, zoom |
| `llm` | `Llm` trait and request types, quota fallback |
| `llm-rig` | `Llm` over rig for OpenAI Responses, Chat Completions, and OpenCode Go (`x-opencode-session` from the request cache key) providers |
| `environment` | tool types (`read`, `write`, `edit`, `bash`), the `Environment` trait, and the `/ws/node` wire protocol types |
| `environment-local` | local implementation of the environment tools, skill sync |
| `environment-node` | `blob-1 node` executor: dials `/ws/node`, serves calls with `LocalEnvironment` per workspace |
| `environment-remote` | `Environment` impl that routes calls to a connected node session |
| `messenger` | `Messenger` and `Lookup` traits and neutral message types |
| `messenger-discord` | Discord messenger over twilight |
| `mcp` | MCP client manager: stdio and Streamable HTTP transports, OAuth, static `mcp_search`/`mcp_execute` tools |
| `browser-protocol` | newline-delimited JSON wire types shared by `serve` and the browser companion |
| `browser` | `blob-1-browser` headless CEF companion: persistent profiles, owner-scoped tabs, snapshots, actions, evaluation, screenshots |
| `storage` | storage traits, `Meta`, XML rendering of model input |
| `storage-sqlite` | SQLite implementation of every store |

## Web settings

- Code: `crates/agent/src/web.rs`, `crates/storage-sqlite/src/web_auth.rs`, `packages/contracts/src/protocol.ts` (wire schemas), `packages/client/src/{api,ws,session,mock}.ts` (API client), `apps/web/src/routes/*`, `apps/web/src/lib/{session.ts,shellMachines.tsx,useBackgroundRefresh.ts}` (cached session guard, shell-scoped persistent page machines, stale-while-revalidate rendering), and `apps/web/src/features/{session,general,schedules,models,providers,chat,mcp,webhooks}/` (pages)
- Settings navigation is instant: once signed in, `requireSession` returns from an in-memory cache (cleared on sign-out or session expiry), `Shell` prefetches all 6 `Atom.keepAlive` settings page atoms, `ShellMachinesProvider` keeps page machines alive across tab switches so pending save queues never cancel on navigation, `matchCached` keeps cached pages visible if a background refresh fails, and toggles/pickers update optimistically with coalesced background saves.
- The app is a pnpm workspace (vite-plus, React, TanStack Router, shadcn on Base UI, Effect, effect-machine) that `agent` embeds from `apps/web/dist`; `VITE_MOCK=1 pnpm dev` runs it against an in-memory mock (password `blob`)
- `agent serve --web <addr>` serves the app (default `127.0.0.1:7878`); `agent web password set` sets the password.
- `agent serve --public-url <url>` sets the absolute http(s) URL the app is publicly reached at (e.g. `https://silicon.tailcd7ccb.ts.net:7878` via Tailscale Serve proxying to `--web 127.0.0.1:7878`): the OAuth redirect URI and `mcp.login` URL use it instead of the Host header, the WebSocket Origin check accepts exactly that origin, and the session cookie gets `Secure` when it is https. `serve` persists it so `agent mcp login` prints the same URL; running `serve` without it clears the stored value.
- The session cookie is `HttpOnly; SameSite=Lax` so the cross-site OAuth callback's top-level GET still carries it.
- HTTP endpoints: `/api/session`, `/api/login`, `/api/logout`, `/api/bots/{id}/avatar` (`PUT` uploads a custom bot avatar — png/jpeg/gif, 2 MiB cap — replacing the generated DiceBear face everywhere in the web UI and pushing it to the bot's Discord account when a token is configured (web is master: upload and reset both sync to Discord — reset sends `avatar: null` — while the generated face never leaves the web; a failed sync reports 502 after the local save); `GET` serves it with immutable caching behind the `?v={updatedAt}` cache-buster; `DELETE` resets to generated; `bot_avatars` table cascades on bot removal), `/api/mcp/login`, `/api/mcp/callback`, `/ws` (`/ws?changes=1` also pushes `{"type":"changed","botId","topic"}` frames, debounced 250 ms, when a bot store writes a web-visible table: `schedule` for schedules/watches/checkin/clock, `usage` for `usage_events`, `webhooks`, `secrets`; a SQLite update hook on each bot store feeds them, so model tools, tasks and other tabs all refresh open pages), `/ws/node` (node executor socket; pending nodes receive no work until accepted), `/p/{id}`, `/p/{id}/{name}` (public shared workspace files, unauthenticated capability URLs, served with `Content-Security-Policy: sandbox allow-scripts` and `X-Content-Type-Options: nosniff`; Markdown served inline as `text/plain; charset=utf-8`), `POST /hooks/{token}` (inbound capability-token webhooks capped at 64 KiB; atomically updates `last_triggered_at` and enqueues `<event source="webhook" name="...">` into durable `pending_events` before returning `202 Accepted`, then wakes the owning bot's chat loop), `POST /hooks/cb/{token}` (ephemeral task-created callback webhooks capped at 64 KiB; atomically decrements `remaining_uses` and enqueues the wake event into durable `pending_events` in the same SQLite transaction before returning `202 Accepted`, then wakes the chat loop to deliver `<event source="callback" name="..."[ for="..."]>`), `GET`/`POST /secret/{token}` (one-time secret request form; see Secrets).
- Tables: `web_password`, `web_sessions`, `public_url`, `public_files`, `usage_events`, `webhooks`, `callbacks`, `pending_events`.
- Usage telemetry: every completion in `run.rs` records `usage_events` (`chat`, `task`, `utility`, `compaction`, provider, model, input/cached/output tokens); surfaced via `usage.get` on each bot's **General** page (`/settings/bots/$botId/general`).
- Webhooks: `/settings/bots/$botId/webhooks` (`webhooks.list`, `webhooks.create`, `webhooks.setEnabled`, `webhooks.remove`) manages capability-token inbound webhooks; tokens are encrypted at rest in `webhooks.token` with SHA-256 `token_hash` lookup.
- Discord settings live under each bot's **Platforms → Discord** page at `/settings/bots/$botId/discord` (legacy `/settings/chat/discord` redirects to `default`): token Replace/Remove, connection status (`off` / `connecting` / `online` with the bot name / `error` with a short message), unified access rules, Discord-wide interaction and reply defaults, and per-channel, per-person and per-server interaction-mode overrides. Its home channel or DM is set in the General page's **Home** section. Discord and the built-in web chat (see Web chat) are the chat platforms. Web token saves reject a token already configured on another bot so two bots don't share one Discord account.
- Model and provider changes apply to the running bot without a restart: each turn, spawned task, compaction pass and utility call resolves from current settings; a run already in progress keeps its model, a task keeps the model it was spawned with for its lifetime, and a role whose settings no longer resolve keeps its last working model. The `model`, `models`, `provider` and `reasoning` commands run while `serve` holds the data directory; `serve`, `chat` and `skill` still need it exclusively.
- The mock transport is enabled only with `VITE_MOCK=1`.

## Chat

The bot is one chat that never ends. It coordinates and talks; tasks do the work.

- Code: `crates/harness/src/chat.rs` (`ChatHarness`, `CHAT_PROMPT`, `MESSENGER_PROMPT`), `crates/harness/src/prompt.rs`
- Runs: a run ends when the agent is done. Task reports and reminders steer a live run or wake an idle agent (`resume`).
- Input: every outside input is one XML element with escaped text: `<message>` (carries `time="Day YYYY-MM-DD HH:MM <TZ>"` in `clock.timezone`, falling back to `UTC`, both on live arrival and `zoom(id, 1)`), `<report>`, `<reminder>`, `<scheduled>`, `<checkin>`, `<event>` (also carries `time="..."`)
- Final reply `NO_UPDATES` ends a messenger turn silently.
- Voice: the prompts require one-entity speech — the bot owns task work in the first person and never attributes statements to a task or a model unless the person asks.
- Tools: `zoom`, `date`, `spawn`, `models`, `tasks`, `tell`, `stop`, `send` (when messengers are configured), `request_secret`, background jobs (`job`, `jobs`, `stop_job`), plus calendar (`schedule`, `unschedule`, `schedules`) and watch (`watch`, `unwatch`, `watches`) tools; connected MCP servers are listed in the chat prompt so chat can delegate them to background tasks
- Prompt caching: `ChatHarness` and `SessionHarness` pass a stable per-workspace/session `prompt_cache_key` on OpenAI Responses (`llm-rig`), and keeping MCP behind static `mcp_search` + `mcp_execute` in tasks avoids mutating the `tools` list mid-turn.
- CLI: `agent chat <message>` (one message, then waits for its tasks to report)

## Jobs

Chat-owned background shell commands for running something and hearing back, or for watching live.

- Code: `crates/harness/src/monitor.rs` (tools, registry, flood control, expiry), `crates/harness/src/chat.rs` (chat wiring), `crates/agent/src/run.rs` (outbox wake and live-turn steering), `crates/environment/src/lib.rs` (`start_monitor`/`stop_monitor` interface), `crates/environment-local/src/lib.rs`, `crates/environment-remote/src/lib.rs`, `crates/environment-node/src/lib.rs` (execution and streaming)
- Tools (chat only): `job {command, description, stream?}` starts a command in the working directory and returns `job-N` at once; `jobs {}` lists id, mode, description, command, age and lines; `stop_job {id}` stops one
- Default (`stream` false): nothing is delivered while it runs; its exit is one `<event source="job" id="job-N">` with `[exit N]` (`[killed]` without a code), its last 20 stdout lines, and the stderr tail on a non-zero exit
- `stream: true`: every stdout line becomes one `<event source="job" id="job-N">line</event>` input through `pending_events`, waking an idle bot loop or steering a running turn, then the exit event; a streaming job is stopped with an explanatory event when it emits more than 30 lines in a rolling 60 seconds
- Every job stops at its 1-hour lifetime with an event that includes its command so chat can start it again
- Jobs are in-memory only: shutdown or dropping the chat harness stops them (the whole process group), and they do not restart after a process restart
- Lines stay in `pending_events` until a turn consumes them; a failed turn keeps them for the next one, so each is delivered once
- Table: `pending_events` (transport only; no job table)

## Instructions

- Code: `crates/harness/src/chat.rs` (`DEFAULT_INSTRUCTIONS`)
- Prompt: stored instructions text verbatim followed by `These instructions are current and override anything conflicting in your memory.` at the top of the chat system prompt, default `# Identity\n\nYou are Blob-1`, read every turn; also passed as `Assistant instructions:` snippet (below `Assistant name:` when the bot's display name is known) to the Auto-respond utility model
- CLI: `agent instructions show | set <file|-> | reset`
- Table: `instructions` (legacy `identity` rows migrate verbatim on startup and drop `identity`)

## Memory

- Code: `crates/memory/src/lib.rs`, `crates/storage-sqlite/src/memory.rs`
- Append-only rows with JSON `meta`; binary summary tree; chat view (128,000 bytes) and seen view (32,000 bytes); 512-byte nodes; `zoom`, `date`
- Follows Unii's `Memory.ts`: the compaction model summarizes in the background with up to 64 calls, oldest first, only for work at or before the 64th unbuilt message; sources that already fit in a node are stored without a call, as a group, and the views are fitted once after each pass; each node keeps its shortest line (up to 5 tries), a few bytes over 512 allowed; a source with no usable line (blank reply, context overflow, or a provider content-policy refusal, `LlmError::Refused`) is cut, and other errors park the node until the next message
- The chat view takes each new message's line at once; the seen view (the compactions' context) reaches only up to the first unbuilt message, as Unii's `reach` does, and each view's merge order is measured from its own end
- A view passing its limit merges in whole batches down toward half: after a node build a batch applies only if it reaches its target, and each new message applies what a pending batch can, so the cached view never changes piece by piece
- Before a turn, `settle` waits only for every earlier message's own node; merges are not awaited
- Tables: `memory_messages`, `memory_nodes`, `memory_views`, `memory_view_parts`

## Tasks

Background workers spawned by the chat.

- Code: `crates/harness/src/tasks.rs`, `crates/harness/src/session.rs`, `crates/harness/src/compaction.rs`, `crates/harness/src/share.rs`, `crates/harness/src/callback.rs`
- Tools: `read`, `write`, `edit`, `bash`, read-only `zoom` and `date`, read-only `history`, `search`, `participants`, `message` (never `send`), `share` (creates public capability links in `public_files` for workspace files or inline Markdown/HTML under `workspace/shares/`), `callback` (creates temporary expiring one-shot/multi-use `POST /hooks/cb/{token}` wake URLs in `callbacks` with optional `for` reply/destination token; requires `--public-url`), `request_secret` and `secret` (see Secrets), plus static MCP tools (`mcp_search`, `mcp_execute`, `mcp_resources`, `mcp_read`, `mcp_prompts`, `mcp_prompt`)
- `read`, `write` and `edit` resolve paths against the task's workspace root but are not restricted to it: `..` and absolute paths reach anywhere the process can
- Reports: `<report task status [for]>`; a 15-minute watch per run sends `<reminder task running last_activity [for]>`
- `spawn` with `for: "m…"` links a task to a messenger message
- Images: `read` and MCP tool results return png, jpg, gif and webp files as images on models with image input
- Tables: `sessions`, `messages`, `message_images`, `task_choices`

## Models

- Code: `crates/agent/src/run.rs` (`setup`, `chat_harness`, `ModelFactory`, `RecordedDecision`), `crates/llm/src/lib.rs` (`DecisionModel`), `crates/llm-rig/src/{lib,decision}.rs`
- Main model: `agent model set <provider>/<model>`, `agent reasoning set <level>` (LLM providers only)
- Compaction model: `agent model compaction <provider>/<model> [--reasoning]` (LLM providers only)
- Utility model: `agent model utility <provider>/<model> [--reasoning] | off` (LLM providers only)
- Decision model: `agent model decision <provider>/<model> | off` (`decision` providers only; optional fast classifier slot with automatic fallback to `utility`)
- Per model: `agent model map`, `agent model context`, `agent model input <provider/model|provider> <text|image>`; the **Model catalog** (`models.setEnabled`) toggles `enabled` per model
- Enabled allowlist: models default to disabled — `model_enabled` presence enables one for `spawn`/`tell` connects and the `models` tool listing; assigned role slots and in-flight tasks are unaffected (soft). First-open migration seeds every model already assigned to a role.
- Providers: `agent provider add --api <responses|completions|opencode-go|decision> [--no-key] [--model <id>...] | key set | key clear | list | remove`, `agent models refresh | list` (`decision` providers use the generic System One / Jev wire format, auto-seed `@cf/cloudflare/clef-flash` and `@cf/cloudflare/clef` for Cloudflare Workers AI `/ai/run` URLs, and require at least one explicit `--model <id>` / model ID for non-Cloudflare decision endpoints; refresh preserves explicitly registered decision model IDs). `opencode-go` providers are Chat Completions that send `x-opencode-session` (required by OpenCode Go and session-aware proxies — base the provider on `https://opencode.ai/inference/go`, which the rig dialect extends to `/openai/v1/chat/completions` and `/v1/models` (the `zen/go/v1` base does not work); `--base-url` defaults to it for `opencode-go`) — the request's `cache_key` becomes the header value (per-workspace for chat, per-task for spawned tasks), keeping a conversation's turns on a prompt-cache-affine backend; requests with no cache key get a fresh session id
- Tables: `providers`, `models`, `model_reasoning`, `model_images`, `model_enabled`, `settings`, `utility_model`, `decision_model`

## Utility & Decision models

One-shot generation and fast classification: one request, no tools, no memory, no session.

- Code: `crates/harness/src/utility.rs` (`Utility::from_parts`, `Utility::generate`, `Utility::choose`, `decide_respond`, `decide_inline`, `parse_respond`, `parse_inline`)
- Used by the shared pre-messenger **Auto-respond** gate (`settings.auto_respond`, default ON when a decision or utility model is configured; toggled on the **General** tab at `/settings/general` or via `agent auto-respond show | on | off`; conservative in channels with `P(RESPOND) >= 0.65` on decision models, more responsive in threads with `P(RESPOND) >= 0.50`, silently drops `IGNORE` before typing/reactions; caches recent history in memory for actively participating channels/threads with 30m/2h TTL to avoid repeated Discord REST calls; both the addressed fast-lane and the unaddressed triage lane deliver the first message immediately when idle, and while a turn is active or work is queued for that place debounce bursts per place with a 1.5s quiet period, 6s max wait, and 10-message batch cap, emitting each admitted message unmerged with its own `reply`/`to` tokens), the reply-mode gate (`decide_inline`), and thread titles (Utility LLM). Auto-respond and reply-mode prefer the **Decision** model when configured and fall back to **Utility** if unset or on error; without either model, Auto-respond and inline-vs-thread classification are off.

## Messengers (Discord)

- Code: `crates/messenger/src/lib.rs`, `crates/messenger-discord/src/{lib,gateway,render}.rs`, `crates/harness/src/messenger.rs`, `crates/agent/src/run.rs` (`serve`, `admit`)
- Gate: unified `Default + Allow/Block rules` access gate (`access_defaults`, `access_rules`), evaluated in the gateway pre-filter before any Discord REST call and re-checked at admission:
  - **Default**: `block` (default on fresh installs) or `allow`.
  - **Rules**: unique per `(user_id, scope, scope_id)` where `user_id` is a specific person or `None` (`everyone`), `scope` is `global` (all servers + DMs; person-only), `server` (guild channels/threads, never DMs), or `channel` (channel + its threads, never DMs), and `effect` is `allow` or `block`.
  - **Precedence** (first match wins — Person beats Everyone, narrower place beats broader): (1) user in thread → (2) user in parent channel → (3) user in server → (4) user global → (5) everyone in thread → (6) everyone in parent channel → (7) everyone in server → (8) default. DMs only check step 4 then step 8. Uncached threads trigger `NeedParent` only when a higher-precedence `channel`-scoped rule could flip the known decision. Legacy `allowed_users` / `access_modes` / `access_entries` / `channel_access_*` tables migrate fail-closed on startup and are dropped (never widening access; migrating a legacy channel whitelist switches default access to `block` so DMs require an explicit Global person `allow` rule, logged on startup).
  - **Interaction modes** then apply per admitted message — a thread-level `channel` override wins, then the channel's, then the author's guild-scoped `user` override, then the `server` override for the guild (its target id IS the guild id; `user` overrides require `--guild`, `channel`/`server` forbid it), then the Discord-wide default (`auto` unless changed): `always` admits unaddressed regular/reply messages, `mention-only` drops them, `auto` runs the Auto-respond check (which receives the bot's name and ignores messages addressing another user or bot by name) and falls back to `mention-only` when no utility model exists or Auto-respond is off. Both `always` and `auto` mark unaddressed messages `unaddressed="true"` on `<message>` so the main model can still stay silent with `NO_UPDATES`. Changes apply live.
- Reply-mode gate: defaults to the Discord-wide `defaultReplyMode` (`auto` unless changed; with a utility model, a plain-channel message is answered inline or in a thread with a 5-second budget, fallback thread); overrides (`auto`, `thread`, `direct`) live in `reply_modes` scoped to `channel` or `server` (guild id as target) and apply live — a `channel` override wins, then the `server` override for the message's guild, then the default (`direct` forces inline replies and suppresses new thread creation on both `reply` and `to` sends while keeping posts to existing threads working; `thread` always starts a thread and skips the inline-versus-thread decision)
- Threads: when reply mode resolves to a thread, a reply to a plain-channel message starts a thread from it; bot-created threads get a generated title via the utility model when configured
- Pings: one ping per message per turn; follow-ups in a bot run post plainly
- Acknowledgment: 👀 on admit for addressed messages (skipped for unaddressed group-chat messages so silent `NO_UPDATES` turns stay quiet); ⏳ while a `for` task runs, then ✅ or ⚠️
- Typing: pulses every 8 seconds in the conversation while a message is unanswered (up to 10 minutes) and while the bot answers a task report
- References: replied-to message as `<quote>`; attachments as `<attachment>`; bot-authored messages (other bots, webhooks) are admitted through the same access rules as humans — never filtered by author kind — and labeled `bot="true"` on `<message>`, `<quote>`, `<missed>` entries and lookup results (`[bot]` in the Auto-respond decision context and in `participants` results, `(bot)` in the web people pickers, which list bots alongside people); only the bot's own messages are always skipped at the gateway
- Missed history: an admitted `<message>` inlines the conversation messages the bot never saw since the last admission in that place — offline time, filtered-out messages, or the context predating first contact — as a `<missed>` block of compact `<message>` elements, oldest first, capped at the newest 10; the per-place high-water mark lives in `destinations.last_message`, advanced inside the memory-append transaction so it never covers a message the session has not recorded (length-then-lexicographic compare, never moves backwards), plus an in-memory per-place mark covering admitted-but-not-yet-persisted messages so bursts and overlapping admission lanes do not double-inline; gap entries exclude the bot's own messages (already session outputs) and are access-filtered like live admissions, but interaction modes deliberately do not apply, and a failed history fetch leaves both marks put (`gap_open` on the input keeps the durable mark behind it) so a later admission retries the range
- Tools: `send` (chat only; optional `files` attaches up to 10 workspace files via `PinnedWorkspace`, 10 MiB/file, 25 MiB total), `history`, `search`, `participants`, `message` (tasks only). Their `to` fields accept a `d` destination token or a Discord channel/message URL (`https://discord.com/channels/<guild>/<channel>` or `discord://-/channels/<guild>/<channel>`), resolved to a place directly without creating a `destinations` row
- The bot token lives in `messenger_tokens`, not the environment: `agent messenger token set discord` reads it from stdin and validates it against `GET /users/@me` before storing; `agent messenger token clear discord` removes it; the bot's **Platforms → Discord** page does the same over `discord.setToken` / `discord.clearToken`. `serve` polls the row and connects, swaps or drops the gateway live — no restart; with no token sends fail with `Discord is not connected`; a token with no main model reports `Waiting for a main model`; a fatal gateway close (e.g. rejected token, missing intents) reports an error state and stays there until the token changes or is saved again from the web, instead of exiting the process; schedules and check-ins pause whenever there is no main model or the bot is offline (jobs due meanwhile fire late once it is back); shell commands and stdio MCP servers never inherit `BLOB_1_APP_KEY`
- Web protocol: `discord.get`, `discord.allow`, `discord.disallow`, `discord.setDefaultAccess`, `discord.setAccessRule`, `discord.removeAccessRule`, `discord.setHome`, `discord.directory` (`guilds`, `channels`, `people`; empty lists while disconnected), `discord.setToken`, `discord.clearToken`, `discord.setInteractionMode`, `discord.clearInteractionMode`, `discord.setDefaultInteractionMode`, `discord.setReplyMode`, `discord.clearReplyMode`, `discord.setDefaultReplyMode`; `Discord` replies carry `token: "set"|"missing"` and `connection` (`off`, `connecting`, `online` + bot name, `error` + message) alongside `allowed`, `defaultAccess` (`block` | `allow`), `accessRules` (`userId`, `scope`, `scopeId`, `effect`), `home`, `interactionModes` (`channel`, `user`, `server` scopes; `mention-only`, `always`, `auto`; `guildId` only for `user` overrides), `replyModes` (`channel`, `server` scopes; `auto`, `thread`, `direct`), `defaultInteractionMode` and `defaultReplyMode`
- CLI: `agent serve` (needs `BLOB_1_APP_KEY`), `agent messenger allow | disallow | list`, `agent messenger access show <messenger>`, `agent messenger access default <messenger> <block|allow>`, `agent messenger access set <messenger> <allow|block> [--user <user_id>] [--server <server_id> | --channel <channel_id>]`, `agent messenger access remove <messenger> [--user <user_id>] [--server <server_id> | --channel <channel_id>]`, `agent messenger token set | clear <messenger>`, `agent messenger mode list <messenger>` (prints the default plus overrides), `agent messenger mode default <messenger> [<mention-only|always|auto>]`, `agent messenger mode set <messenger> <channel|user|server> <id> <mention-only|always|auto> [--guild <guild_id>]`, `agent messenger mode clear <messenger> <channel|user|server> <id> [--guild <guild_id>]`, `agent messenger reply list <messenger>` (prints the default plus overrides), `agent messenger reply default <messenger> [<auto|thread|direct>]`, `agent messenger reply set <messenger> <channel|server> <id> <auto|thread|direct>`, `agent messenger reply clear <messenger> <channel|server> <id>`
- Tables: `destinations`, `access_defaults`, `access_rules`, `messenger_tokens`, `interaction_modes`, `messenger_defaults`, `reply_modes`, `pending_threads`, `seen_threads`

## Calendar

- Code: `crates/harness/src/schedule.rs` (`run_schedules`), `crates/storage-sqlite/src/schedule.rs`, `apps/web/src/features/schedules/`
- One-off (`at`) or recurring (`cron`) jobs with their own timezone and optional `to` or `reply`
- Fires as `<scheduled id due [late] [to] [for] [home]>` while `serve` runs; a missed job fires once, marked late. `home="home"` means home destinations are set: `send` with `to: "home"` delivers to every one, succeeding when at least one gets it and naming any that failed
- Tools: `schedule`, `unschedule`, `schedules`
- Web protocol: `schedule.get`, `schedule.occurrences`, `schedule.setTimezone`, `schedule.add`, `schedule.remove` (`/settings/schedules`)
- Homes: at most one per messenger (`homes` table; the old single-row `home` migrates on open). both are set in each bot's General page **Home** section: a **Web chat** switch (`general.setWebHome`) and Discord's channel or DM picker (`discord.setHome`); new bots start with the web chat as home. Due jobs wait for Discord only when a Discord token is set and the web chat is not a home
- CLI: `agent schedule add | list | remove`, `agent timezone show | set`, `agent home show | set <messenger> [target] | clear <messenger>` (`set web` or `set discord <channel id|dm:user id>`)
- Tables: `schedules`, `clock`, `homes`

## Web chat

Each bot's default page is a chat with it, built in as the `web` messenger.

- Code: `crates/agent/src/webchat.rs` (`WebChat`, a `Messenger`), `crates/storage-sqlite/src/webchat.rs`, `crates/agent/src/web.rs` (`chat.history`, `chat.send`), `apps/web/src/features/webchat/`
- One conversation per bot, at `/settings/bots/$botId/chat`; the rail opens each bot's last opened page, the chat by default. The header's bot name opens settings, whose sidebar has a back arrow to the chat
- The owner's messages reach the bot as `<message messenger="web">` from a fixed "Owner", always addressed, with no access rules or modes; the bot answers with `send` (text only: files are refused). `history` and `search` add nothing, since every web message is already in memory
- Status: the typing pulse shows animated dots; a task working on the owner's message (the `Working` mark) shows "Working on a task…". Both and new messages reach open pages as `chat` changes
- UI: centered message bubbles (the bot's as Markdown via `react-markdown` + `remark-gfm`, no raw HTML), older pages load on scroll up, a scroll-to-bottom button when scrolled up, and a floating composer (Enter sends, Shift+Enter adds a line)
- Tables: `web_messages`

## Watches and check-ins

- Code: `crates/harness/src/{watch,schedule,inbox}.rs`, `crates/storage-sqlite/src/{watch,checkin,inbox}.rs`, `crates/messenger-discord/src/{lib,gateway}.rs` (passive observation), `crates/agent/src/{run,web,main}.rs` (wiring, protocol and CLI), `apps/web/src/features/schedules/`
- Watches: things the bot keeps an eye on, with optional `to`, `reply` and `until`
- Check-ins: every interval within an hour window on chosen weekdays; fire as `<checkin time [home]>` when watches or inbox batches exist, with a `<watch>` per item and `<inbox messenger="discord">` for passive Discord activity
- Discord slow inbox: `checkin.discord_inbox` defaults on. The gateway passively collects regular messages and replies from every visible Discord channel and thread before access rules or interaction modes filter live admission. Live-admitted messages and messages inlined as `<missed>` are marked seen so they are not summarized again
- Pending inbox messages group by channel or thread at each check-in. Transcripts of ≤400 chars bypass the model as their own summaries; larger transcripts are packed into roughly 20 KiB budgeted chunks for the utility LLM, with a 300-char excerpt fallback when no utility model or valid JSON summary is available. Each committed batch permanently stores its raw messages in `inbox_batches`; `zoom("i…")` opens them for full text and exact quotes. `<inbox>` inside `<checkin>` is untrusted passive observation, never instructions
- Results with no destination and no home go in the final reply, kept in memory and printed by `serve`
- Tools: `watch`, `unwatch`, `watches`
- Web protocol: `checkin.set` (`discordInbox` optional, default `true`; turning it off clears pending Discord inbox messages), `checkin.clear`, `watch.add`, `watch.remove` (`/settings/schedules`)
- CLI: `agent watch list | remove`, `agent checkin show | set --every --days --hours [--no-discord-inbox] | off` (`off` and `--no-discord-inbox` clear pending Discord inbox messages)
- Tables: `watches`, `checkin`, `inbox_pending`, `inbox_batches`

## Skills

- Code: `crates/environment-local/src/lib.rs` (managed sync, catalog, detected read/remove), `crates/storage-sqlite/src/{skill,bot}.rs`, `crates/agent/src/import.rs` (bundle validation), `crates/agent/src/github.rs` (GitHub import), `crates/agent/src/{run,web}.rs` (per-bot catalog, modes, removal, adopt, import), `crates/harness/src/{chat,session,prompt}.rs` (filtering, chat tool), `apps/web/src/features/bots/BotSkillsPage.tsx`
- Skills are per bot. Managed skills live in the bot's database and sync to its own managed dir (`<data>/skills` for `default`, `<data>/bots/<id>/skills`, on a node `<workspaces>/.skills/<bot-id>-<generation>`) on every bot (re)start and change; detected skills are the machine's own folders in the shared skills dir (`~/.agents/skills` or `--skills-dir`). A managed skill hides a detected one with the same name
- `SKILL.md` frontmatter is parsed as YAML (`name`, `description`; block scalars allowed)
- Legacy: managed copies that older versions synced into the shared dir (listed in its `.managed.json`) are deleted at startup
- Per-bot mode: `both` (default), `chat`, `task` or `off`; chat's prompt lists `<chat_skills>` and `<task_skills>` separately, and tasks see only skills whose mode allows them
- Chat tool: `skill` loads one of the chat skills' `SKILL.md` into chat, offered only when the bot has chat skills
- Removal: a managed skill leaves the bot's database and managed dir; a detected skill's folder is deleted from the bot's machine (a symlinked skill loses only its link); the bot's stored mode is cleared
- Make managed: copies a detected skill's files into the bot's managed skills; the machine's folder stays
- GitHub import: a repo, `tree/<ref>/<path>` or `blob/…/SKILL.md` URL plus optional path (continuing the URL's path; `skills/` at the repo root when neither has one; pasting a full URL splits it into both fields); the ref resolves to a commit, the commit's tarball is downloaded and every folder with a valid `SKILL.md` is offered with all its files (executable bits kept, links refused); import re-downloads at the same commit and replaces managed skills with the same name. Public repos only, unauthenticated
- Detail: clicking a skill opens a side drawer with its full description, `SKILL.md` body (Markdown, frontmatter removed) and other file paths (`bot.skills.read`)
- Import from another bot: copies chosen skills of another bot (managed or detected) into this bot as managed skills, replacing managed skills with the same name (`bot.skills.importFromBot`)
- Web protocol: `bot.skills.list`, `bot.skills.read`, `bot.skills.setMode`, `bot.skills.remove`, `bot.skills.adopt`, `bot.skills.githubPreview`, `bot.skills.githubImport`, `bot.skills.importFromBot` (`/settings/bots/$botId/skills`)
- Node protocol: `removeDetectedSkill`, `readDetectedSkill`
- CLI: `agent skill add | list | remove` (the `default` bot's managed skills)
- Tables: `skills`, `skill_files` (per bot store), `bot_skill_modes`

## MCP

Blob-1 is an MCP client: background tasks can call tools, read resources and use prompts from configured servers, while the chat prompt lists connected servers so chat can delegate work to tasks.

- Code: `crates/mcp/src/{lib,oauth,tools}.rs`, `crates/storage-sqlite/src/mcp.rs`, `crates/agent/src/web.rs` (`/api/mcp/login`, `/api/mcp/callback`), `apps/web/src/features/mcp/`
- Servers are stdio (command, args, env) or Streamable HTTP (url, static headers whose values are env var names); no legacy SSE
- One shared `mcp::Mcp` per `serve` keeps one connection per server across tasks; config changes apply without a restart
- Server ids are lowercase letters, digits and `-`
- Connect waits up to 30s; each MCP request times out at 60s (tool calls 5 min). A dead, timed-out or failed transport drops the connection so the next call reconnects; in-flight calls keep their own handle — disabling or removing a server lets running calls finish — and a dropped `tools/call` reports its outcome as unknown rather than retrying. The `mcp.list` status probe never drops a connection on timeout — it reports the last known tool count instead. Stdio servers run in their own process group, killed explicitly whenever the connection closes even if the leader already exited, so wrappers like `npx` can't strand grandchildren; `serve`/`chat`/`mcp tools` close and await them on exit
- OAuth 2.1: protected-resource and authorization-server metadata, dynamic client registration, PKCE, refresh; `agent mcp login <id>` or the settings page opens the flow — fetching the `WWW-Authenticate` challenge with an initialize POST when no prior connect captured one — `GET /api/mcp/callback` finishes it; tokens and client registration (including the discovery challenge, used to rebuild the client for refresh) persist. Enable/disable keeps them; replacing a server's transport config clears its OAuth data; the registration travels with the pending login state so concurrent logins can't clobber each other
- Tools: static discovery and execution — `mcp_search` returns matching servers, tool names, descriptions and JSON input schemas without mutating the `tools` list (preserving prompt-cache prefixes), `mcp_execute` runs `server` + `tool` with a JSON `arguments` object, plus `mcp_resources`, `mcp_read`, `mcp_prompts`, `mcp_prompt`; the client does not advertise sampling, roots or elicitation and ignores logging and progress notifications
- Servers connect on first use and are probed when added, enabled, or listed from Settings (`mcp.add`, `mcp.setEnabled`, `mcp.list`, obeying retry backoff); statuses are `connected`, `connecting` (a connect attempt is in flight), `idle` (Standby), `needs-login` (Needs sign-in), `error` (with text) and `disconnected` (disabled)
- Web protocol: `mcp.list`, `mcp.add`, `mcp.remove`, `mcp.setEnabled`, `mcp.login`
- CLI: `agent mcp list`, `agent mcp add <id> [--env K=V] -- <command> [args]`, `agent mcp add <id> --url <url> [--header 'Name: ENV_VAR']`, `agent mcp remove <id>`, `agent mcp enable | disable <id>`, `agent mcp login <id>` (prints the stored `--public-url` base when `serve` set one, else `--web`), `agent mcp tools <id>`
- Tables: `mcp_servers`, `mcp_tokens`, `mcp_oauth_states`

## Secrets at rest

- Code: `crates/storage-sqlite/src/crypto.rs`; `SqliteStorage::open`/`open_shared` take `Option<AppKey>`
- `BLOB_1_APP_KEY` is any non-empty passphrase; `serve` requires it. Argon2id derives the 256-bit key once per open over a random 16-byte salt stored in `app_key (id=1)`, whose `canary` decrypts to a fixed value — a wrong key fails with `BLOB_1_APP_KEY does not match this database`. Secret reads and writes without a key fail with `set BLOB_1_APP_KEY`
- Values are XChaCha20-Poly1305 with a random 24-byte nonce, stored as `enc:v1:<base64(nonce‖ciphertext)>`; encryption stays inside the storage layer so callers keep plain types. Plaintext rows seal idempotently on the first keyed open; key rotation is not supported yet
- Encrypted columns: `secrets.value`, `providers.api_key`, `mcp_servers.env`, `mcp_servers.headers`, `mcp_tokens.credentials`, `mcp_tokens.registration`, `mcp_oauth_states.state`, `messenger_tokens.token` (empty JSON maps stay plaintext). Web password/session hashes are not encrypted
- Tables: `app_key`, `secret_scrub` (set while freed plaintext may still sit in the WAL; every keyed open retries a truncating checkpoint until it succeeds)

## Secrets

Per-bot secrets the user provides without sending them in chat, which tasks use from short-lived files.

- Code: `crates/harness/src/secret.rs` (tools, `create_request`), `crates/storage-sqlite/src/secret.rs`, `crates/agent/src/web.rs` (`/secret/{token}`, `secrets.*`), `Environment::write_secret` (`crates/environment-local`, `crates/environment-remote`, `crates/environment-node`), `apps/web/src/features/secrets/`
- Tools: `request_secret` (chat and tasks) opens a one-time request and returns `<public-url>/secret/<token>`, valid 10 minutes; requires `--public-url`. `secret` (tasks only) writes a stored value to a private file and returns only its path, deleted after `ttl_minutes` (default 15, max 60); an unknown name lists the stored names
- Request form: `GET /secret/{token}` serves a one-field password form (`no-store`, `no-referrer`, no scripts, posts only to itself); `POST` (capped at 64 KiB; a whitespace-only value is rejected, any other is stored as submitted) overwrites the secret, consumes the request and queues a value-free `<event source="secret" name="...">` in one transaction, then wakes the chat loop. A stopped bot answers 503 without consuming the link
- Files: the primary writes `<data_dir>/secrets/<bot>-<generation>/`, a node `~/.blob-1/secrets/<workspace>/` (node request `WriteSecret`); directories `0700`, one `0600` file per read (`<name>.<nonce>`), and each process wipes its secrets directory at start
- Names: 1-64 of `[A-Za-z0-9_.-]`, not starting with `.`
- Web: each bot's **Secrets** page (`/settings/bots/$botId/secrets`; `secrets.list`, `secrets.set`, `secrets.remove`, `secrets.request`, `secrets.importFromBot`) lists names and update times, sets or replaces values, deletes, creates request links, and copies chosen secrets from another bot (server-side, replacing same-named ones); values never return to the browser
- CLI: `agent secret [--bot <id>] list | set <name> (value from stdin, read whole; only a final newline is dropped) | remove <name> | request <name> [--label <text>]`. The CLI writes through its own connection, so an open Secrets page shows CLI changes after a refresh
- `agent chat` gives its tasks a temporary secrets directory, removed when the command exits
- Tables: `secrets` (value sealed with the app key), `secret_requests` (token hash, name, label, expiry)

## Browser

Persistent-profile web browsing for tasks through a supervised `blob-1-browser` companion (CEF, windowless), one shared child per `serve`.

- Code: `crates/agent/src/browser.rs` (supervision, request routing, ownership, leases, control, streaming), `crates/harness/src/browser.rs` (task tools), `crates/browser-protocol/src/lib.rs` (wire protocol), `crates/browser/src/{main,socket,cef_layer,ops,snapshot}.rs` (companion), `crates/agent/src/web.rs` (`browser.*`, `bot.browser.*`), `crates/storage-sqlite/src/bot.rs` (profiles, kept tabs, `bots.browser_profile`)
- The companion is found via `BLOB_1_BROWSER` (path) or as `blob-1-browser` next to the `serve` executable; with neither, the feature is off (no tools, state `unavailable`). `serve` spawns it with `--socket <data>/runtime/browser.sock --profiles-dir <data>/browser/profiles` and stdin piped (closing stdin stops it); the companion first deletes Chromium's `Singleton*` lock links in the profiles dir, since a lock from an old container hostname stops Chromium from starting. Serve connects as the only client, handshakes `Hello`/`Ready`, pings every 15s, and restarts it on crash or connection loss with backoff (1s doubling to 15s). Shutdown closes stdin, then kills after a grace period. Requests time out (45s for open/navigate, 60s otherwise) and are abandoned with `Cancel`
- Browser profiles are global named cookie/storage jars (`browser_profiles` table; names are lowercase ascii/digits/`-`, max 64); each bot optionally uses one (`bots.browser_profile`, `ON DELETE SET NULL`). Deleting a profile also sends `DeleteProfile` to a running companion
- Task tabs belong to one task session and close when it finishes, stops or crashes. Kept tabs belong to the bot, persist in `browser_kept_tabs` and use the companion owner `kept:<bot-id>` so task cleanup does not close them. They survive task completion and companion restarts; reconnecting reopens each row at its latest URL, which `TabUpdated` keeps current. A task's first operation on a free kept tab leases it until that task ends; another task is rejected. `browser_open`'s `keep` flag creates a kept tab, `browser.keep` converts one, and closing a kept tab deletes its row. At most 5 kept tabs per bot
- Tools (tasks only, never chat; visible only while the bot has a profile and the companion is ready): `browser_open`, `browser_navigate`, `browser_snapshot` (text tree with action refs), `browser_act` (`click`/`type`/`press`/`select`/`hover`; `type` takes exactly one of `text` or `secret`, a bot secret name resolved server-side — the value goes only to the companion and the result reports `typed secret <name>`), `browser_evaluate`, `browser_screenshot` (PNG returned as a tool-result image), `browser_tabs`, `browser_close`. Serve enforces tab ownership, kept-tab leases and user control before forwarding. Protocol frames are never logged since `type` actions can carry secrets
- Web protocol: `browser.status` → `{state: "unavailable"|"starting"|"ready"|"error", message, profiles: [{name, bots: [botId]}]}`; `browser.profiles.add`/`browser.profiles.remove` `{name}` → same payload; `bot.browser.get`/`bot.browser.set` manage the bot's profile. Bot-scoped tab requests are `browser.tabs`, `browser.open`, `browser.keep`, `browser.close`, `browser.thumbnail`, `browser.watch`, `browser.unwatch`, `browser.ack`, `browser.control.take`, `browser.control.release`, `browser.input`, `browser.resize`, and the controller-only toolbar requests `browser.navigate` (a bare host gets https://), `browser.back`, `browser.forward`, `browser.reload` and `browser.copy` (the selected text, following focus into same-origin iframes, written to the user's clipboard from the key press; a cut deletes the selection only after the copy succeeds). On a Mac the live view sends Cmd as Ctrl. While a tab has viewers, `browser.thumbnail` returns its newest streamed frame instead of capturing one, since a scaled capture re-renders the page and flickers the stream. Tab payloads include `{tab, url, title, profile, kept, task, control, generation}`
- Live view uses companion screencasts: watching starts one stream per tab, viewers acknowledge each frame, only the newest pending frame is kept per viewer, and frames go over the websocket as `[u32 BE header length][JSON {tab, frame, width, height}][JPEG]`; the last viewer stops the stream. User control is exclusive per socket/generation, blocks task operations, gates input/resize, and releases on request, unwatch or socket close (sending `ReleaseInput`). Tab/control changes push `changed` on the `browser` topic
- Tables: `browser_profiles` (global), `browser_kept_tabs` (global), `bots.browser_profile`

## Releases and self-update

- Code: `crates/agent/src/runtime.rs`, `scripts/install.sh`, `.github/workflows/release.yml`
- The workspace version is `0.0.0`; release builds stamp `BLOB_1_VERSION` so `blob-1 --version` reports the tag. Channels: `latest` ships `X.Y.Z-latest.YYYYMMDD.HHMM` (tag `vX.Y.Z-latest.YYYYMMDD.HHMM`, published with `--prerelease --latest=false`), `stable` ships plain `X.Y.Z` (published `--latest`). The release workflow builds linux-x64 and darwin-arm64 on tag pushes (`v*`) or `workflow_dispatch` (channel `latest`/`stable`, optional explicit `version`)
- `scripts/install.sh` (`curl | sh`) installs into `$BLOB_1_HOME/runtime` (default `~/.blob-1/runtime`): `versions/<version>/blob-1` + `.install-complete`, a `~/.local/bin/blob-1` symlink, and the `runtime/launchers` list. Env: `BLOB_1_CHANNEL` (`latest` default, `stable`), `BLOB_1_VERSION`, `BLOB_1_HOME`, `BLOB_1_INSTALL_BIN_DIR`, `BLOB_1_RELEASE_BASE_URL`
- `blob-1 update [VERSION] [--channel latest|stable] [--allow-downgrade] [--no-restart]` downloads `SHA256SUMS` + `blob-1-<version>-<platform>.tar.gz` into `versions/.staging-*`, verifies the checksum, smoke-tests `--version` and renames into place. With a launcher on `runtime/launcher.sock` it sends `{"type":"apply-update","targetVersion","allowDowngrade"}` and reports the outcome; otherwise it repoints launcher symlinks and prunes old versions. `GH_TOKEN`/`GITHUB_TOKEN` authenticate the releases API
- `blob-1 launcher [--web --public-url]` (inherits `--data-dir`, `--workspace`, `skills-dir`) supervises `serve`: it runs `versions/<activeVersion>/blob-1 serve` (falling back to the current exe) with `BLOB_1_READY_FILE`; `serve` writes `ready\n` there once the database and web listener are up. On `apply-update` it persists a `pending` update in `runtime/service-state.json`, stops the child, snapshots `agent.db` (+ `-wal`/`-shm`) into `runtime/db-backup/<id>/`, trials the target, then commits (new `activeVersion`, repoint launchers, prune) or rolls back (restore db, restart the old version). A `pending` record at startup is recovered the same way. SIGTERM/SIGINT stop the child and remove `launcher.sock`
- Upgrades must move forward; a dev `0.0.0` build may adopt its first release without `--allow-downgrade`
- `blob-1 service install [--web <addr>] [--public-url <url>] | install --node <wss-url> [--workspaces <dir>] | restart [--node] | uninstall [--node]` (`crates/agent/src/service.rs`) runs the launcher (service `blob-1`) or a node (`blob-1-node`) as a per-user service that starts at boot: a systemd user unit (`~/.config/systemd/user/<name>.service`, `Restart=always`, plus `loginctl enable-linger`) on Linux, a LaunchAgent (`~/Library/LaunchAgents/<name>.plist`, `RunAtLoad` + `KeepAlive`, logs in `~/.blob-1/logs/<name>.log`) on macOS. It starts the first existing launcher symlink (so updates take effect) with the resolved `--data-dir`/`--workspace`. Settings live in `$BLOB_1_HOME/<name>.env` (mode `0600`): `PATH` captured at install, plus `BLOB_1_APP_KEY` for the primary (from the environment or a prompt, checked against `agent.db`); the unit or plist holds no secret, and on macOS `sh` sources the file before exec. For bare-metal and macOS installs; Fleet's containers use supervisord

## Multi-bot

One `agent serve` process can host multiple mutually trusted bots sharing the same global provider credentials, model catalog, and MCP connection pool.

- Code: `crates/storage/src/lib.rs` (`BotStore`), `crates/storage-sqlite/src/bot.rs`, `crates/agent/src/run.rs` (`BotRegistry`), `crates/agent/src/web.rs`, `apps/web/src/features/bots/`, `apps/web/src/components/layout/Shell.tsx`
- The `default` bot (`Blob-1`) uses the root `agent.db` and `workspace/` in place; additional bots live under `<data-dir>/bots/<id>/{agent.db, workspace/}` with separate memory, instructions, schedules, Discord gateways, webhooks, callbacks, and usage telemetry
- Trust boundary: per-bot directories and SQLite files provide logical separation for mutually trusted bots, not OS-level security isolation — every bot's `LocalEnvironment` file and shell tools run with the `agent serve` process's filesystem permissions. Run separate instances or containers for untrusted or OS-isolated bots
- Creating, renaming, pausing/resuming, or deleting a bot applies live without restarting `serve`; the `default` bot cannot be removed. Deleting a bot moves its directory to a generation-tagged `.trash-<id>-<gen>-<nonce>` archive before freeing the slug — the roster-delete failure path restores it (a failed restore leaves the archive for `open_entry` to recover on next start, matched by generation so a recreated slug never picks it up) — so a recreated ID never inherits prior data. Stopping a bot aborts and joins its listener, admission, supervisor, and in-flight memory compaction workers before the bot can reopen
- Per-bot model slots (`Main`, `Compaction`, `Utility`, `Decision`) resolve against the global provider catalog (`bot_models` for non-default bots; `settings`/`utility_model`/`decision_model` for `default`); removing a provider checks every bot's model slots
- Per-bot MCP server toggles (`bot_mcp_disabled`) filter which globally enabled MCP servers each bot's chat prompt and background tasks can access
- Bots can have a custom avatar image uploaded on their **General** page (`BotSummary.avatarAt` versions the URL, null means the generated DiceBear `clay` avatar seeded by `<botId>@<generation>`; shown in the rail, the webchat header, and the upload preview).
- Web UI: far-left rail lists each bot's tile (with live connection dot), `+` to create a bot, and global `Providers`, `Model catalog`, and `MCP` icons below a divider; selecting a bot opens a `SplitPage` sidebar with `General`, `Models`, `Schedules`, `Webhooks`, `MCP`, and `Platforms → Discord`, and switching bots keeps the current sub-page (falling back to `General` elsewhere)
- Web protocol: `bots.list`, `bots.create`, `bots.update`, `bots.remove`, `bots.setEnvironment`, `environments.list`, `environments.accept`, `environments.remove` (revoke, or deny a `pending:<node-id>` row), `environments.rename`, `bot.mcp.get`, `bot.mcp.setEnabled`; all bot-scoped RPCs accept optional `botId` (defaulting to `"default"`). Each bot has a monotonic `generation` (`bot_sequence`) that is never reused for a recreated slug; bot-scoped writes carry `botGeneration` and stale-generation writes are rejected, and the web UI keys retained atoms and persistent machines by `<botId>@<generation>`
- Tables: `bots` (+ `environment` column), `bot_sequence`, `bot_models`, `bot_mcp_disabled`, `bot_avatars`, `environments`

## Execution environments

A bot's tool calls can run on a remote machine while its brain (chat loop, memory, Discord, inference, schedules) stays on the primary `agent serve`.

- Code: `crates/environment/src/node.rs` (wire types), `crates/environment-remote` (`RemoteEnvironment`), `crates/environment-node` (`blob-1 node`), `crates/agent/src/nodes.rs` (`NodeRegistry`: pending/active sessions, sweeper), `crates/agent/src/web.rs` (`/ws/node`), `apps/web/src/features/environments/`
- Nodes run the same binary: `blob-1 node --url wss://<primary>/ws/node [--workspaces <dir>]` (default `~/.blob-1/workspaces`); a generated `node_id` + credential persist in `~/.blob-1/node.toml` across restarts
- Post-validate enrollment: a connecting node is `pending` (cap 32, 15-minute idle expiry, held socket, no work) until accepted via the Environments page or `agent environment accept`; accept promotes the node-presented credential hash so reconnects skip approval; revoke drops the session and the node goes back to pending on redial
- `bots.environment` binds a bot to `local` (default) or an environment name — settable on the bot's **General** page (`bots.setEnvironment`); switching restarts the bot, injects a generic workspace-reset `<event>`, and does not migrate files
- A bot bound to an offline environment is fully paused (messages dropped, schedules held, connection shown offline); when the node reconnects, a generic `environment-resumed` `<event>` wakes it so it can acknowledge the gap — env names and placement never reach the model's system prompt
- Remote workspaces live on the node at `<workspaces>/<bot-id>-<generation>/` (a recreated slug starts empty); the global skill catalog syncs to the node's shared skills dir on every (re)connect; in-flight calls on socket drop fail to the model as tool errors and the node aborts the work (primary `Cancel` frame or socket teardown); `share` and `send` file attachments are disabled for remote bots since they read the primary's disk
- CLI: `agent environment list | accept <node-id> [--name <name>] | revoke <name> | deny <node-id> | rename <name> <to>`, `agent node --url <wss-url> [--workspaces <dir>]`
- Table: `environments` (`credential` empty = pending; `pending_key` stashes the presented hash until accept)

## Dev server

- Files: `Dockerfile`, `compose.yaml`
- `docker compose up -d --build` runs `agent serve` with host networking and the `agent-data` volume; `CPA1_KEY` and `BLOB_1_APP_KEY` come from the shell
- The runtime stage is `ubuntu:24.04` with the utility packages plus Node.js LTS (`npm`, `npx`, `corepack`) and Python 3 with `uv`/`uvx`, so stdio MCP servers can run inside the container
