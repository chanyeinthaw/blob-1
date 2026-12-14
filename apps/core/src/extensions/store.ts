import { miniApp, readManifest } from './miniApps.ts'
import { threadBundle } from './thread.ts'
import { Effect } from 'effect'
import { SqlClient } from 'effect/sql'
import type { ExtensionItem, ExtensionKind, RequestPayload } from '@blob-1/contracts'
import { bytes, json, stringList } from '../shared/encoding.ts'
import { now, problem } from '../shared/services.ts'
import { sha, token } from '../shared/crypto.ts'
import { availability, type Peer } from './protocol.ts'

export interface ExtensionRow {
  id: string
  name: string
  kind: ExtensionKind
  command: string | null
  args: string
  cwd: string | null
  enabled: number
  auto_restart: number
  http_enabled: number
  allowed_secrets: string
  last_seen: number | null
  created_at: number
}
export const readExtension = Effect.fn('readExtension')(function* (id: string) {
  const sql = yield* SqlClient.SqlClient
  const [row] = yield* sql<ExtensionRow>`select * from extensions where id=${id}`
  if (!row) return yield* problem('Unknown extension ' + id)
  return row
})
export const mint = Effect.fn('mint')(function* (id: string) {
  const sql = yield* SqlClient.SqlClient
  const key = 'ext_' + (yield* token).slice(0, 48)
  const rows =
    yield* sql`update extensions set token_hash=${yield* sha(bytes(key))} where id=${id} and kind!='thread' returning id`
  if (!rows.length) return yield* problem('Expected a local or remote extension')
  return { token: key }
})
const extensionDefaults = (p: RequestPayload<'extensions.register'>, name?: string) => ({
  name: p.name || name || p.id,
  command: p.command ?? null,
  args: p.args ?? [],
  cwd: p.cwd ?? null,
  autoRestart: Number(p.autoRestart ?? true),
  httpEnabled: Number(p.httpEnabled ?? false),
  allowed: p.allowedSecrets ?? [],
})
export const register = Effect.fn('register')(function* (p: RequestPayload<'extensions.register'>) {
  if (p.kind === 'local' && !p.command?.trim())
    return yield* problem('Local extensions require a command')
  const sql = yield* SqlClient.SqlClient
  const bundle = p.kind === 'thread' ? yield* threadBundle(p.id) : yield* readManifest(p.id)
  const app = yield* miniApp(bundle, p.id)
  if (p.kind === 'ui' && !app) return yield* problem('A UI extension needs a Mini App')
  const key = p.kind === 'remote' ? 'ext_' + (yield* token).slice(0, 48) : null
  const defaults = extensionDefaults(p, bundle.name)
  yield* sql`insert into extensions(id,name,kind,command,args,cwd,token_hash,auto_restart,http_enabled,allowed_secrets,created_at) values(${p.id},${defaults.name},${p.kind},${defaults.command},${yield* json(defaults.args)},${defaults.cwd},${key ? yield* sha(bytes(key)) : null},${defaults.autoRestart},${defaults.httpEnabled},${yield* json(defaults.allowed)},${yield* now})`
  return { id: p.id, token: key }
})
const status = (extension: ExtensionRow, ready: boolean, connected: boolean, running: boolean) => {
  if (!extension.enabled) return 'disabled'
  if (extension.kind === 'ui') return 'ready'
  if (!ready) return 'waiting_for_secrets'
  if (connected) return 'online'
  if (running) return 'starting'
  return extension.kind === 'remote' ? 'offline' : 'stopped'
}
const chatWindow = Effect.fn('Extension.chatWindow')(function* (id: string) {
  const sql = yield* SqlClient.SqlClient
  const [window] = yield* sql<{
    message: number
    title: string
  }>`select message_id as message, json_extract(descriptor,'$.title') as title
    from web_surfaces where content is not null and json_extract(descriptor,'$.component')='OpenUI'
    and json_extract(descriptor,'$.storage')=${id} order by message_id desc limit 1`
  return window
})
export const view = Effect.fn('Extension.view')(function* (
  row: ExtensionRow,
  peer: Peer | undefined,
  processRunning: boolean,
  icons: boolean,
) {
  const allowedSecrets = yield* stringList(row.allowed_secrets)
  const ui = yield* readManifest(row.id).pipe(
    Effect.flatMap(bundle => miniApp(bundle, row.name, icons)),
    Effect.match({
      onSuccess: app => ({ app }),
      onFailure: e => ({ appError: e.message }),
    }),
  )
  const saved = icons && 'app' in ui && !ui.app ? yield* chatWindow(row.id) : undefined
  const state = peer
    ? yield* availability(peer, allowedSecrets)
    : { ready: true, missing: [], unauthorized: [] }
  return {
    ...ui,
    chatWindow: saved,
    id: row.id,
    name: row.name,
    kind: row.kind,
    command: row.command,
    cwd: row.cwd,
    enabled: !!row.enabled,
    autoRestart: !!row.auto_restart,
    httpEnabled: !!row.http_enabled,
    allowedSecrets,
    args: yield* stringList(row.args),
    lastSeen: row.last_seen,
    createdAt: row.created_at,
    connected: !!peer,
    home: peer?.home ?? false,
    processRunning,
    state: status(row, state.ready, !!peer, processRunning),
    missingSecrets: state.missing,
    unauthorizedSecrets: state.unauthorized,
    tools: peer?.tools.map(t => t.name) ?? [],
  } satisfies ExtensionItem
})
