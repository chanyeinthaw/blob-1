import { miniApp, chatWindow } from '@blob-1/workspace/miniApps'
import { readManifest } from './manifest.ts'
import { threadBundle } from '../transports/thread.ts'
import { Effect } from 'effect'
import { ExtensionStore, type ExtensionRow } from '@blob-1/storage/extensions'
import type { ExtensionItem, RequestPayload } from '@blob-1/contracts'
import { bytes, json, stringList } from '@blob-1/shared/encoding'
import { now, problem } from '@blob-1/shared'
import { sha, token } from '@blob-1/shared/crypto'
import { availability, type Peer } from './dispatcher.ts'

export const readExtension = Effect.fn('readExtension')(function* (id: string) {
  const db = yield* ExtensionStore
  const [row] = yield* db.byId(id)
  if (!row) return yield* problem('Unknown extension ' + id)
  return row
})
export const mint = Effect.fn('mint')(function* (id: string) {
  const db = yield* ExtensionStore
  const key = 'ext_' + (yield* token).slice(0, 48)
  const rows = yield* db.rotate(yield* sha(bytes(key)), id)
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
  const db = yield* ExtensionStore
  const bundle = p.kind === 'thread' ? yield* threadBundle(p.id) : yield* readManifest(p.id)
  const app = yield* miniApp(bundle, p.id)
  if (p.kind === 'ui' && !app) return yield* problem('A UI extension needs a Mini App')
  const key = p.kind === 'remote' ? 'ext_' + (yield* token).slice(0, 48) : null
  const defaults = extensionDefaults(p, bundle.name)
  yield* db.insert({
    id: p.id,
    name: defaults.name,
    kind: p.kind,
    command: defaults.command,
    args: yield* json(defaults.args),
    cwd: defaults.cwd,
    token: key ? yield* sha(bytes(key)) : null,
    autoRestart: defaults.autoRestart,
    http: defaults.httpEnabled,
    secrets: yield* json(defaults.allowed),
    now: yield* now,
  })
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
    origin: row.origin,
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

export const loadMiniApp = Effect.fn('Extension.loadMiniApp')(function* (id: string) {
  const row = yield* readExtension(id)
  if (!row.enabled) return yield* problem('Extension stopped: ' + id)
  const { dir, ui } = yield* readManifest(id)
  return { dir, ui, name: row.name }
})
