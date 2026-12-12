import { event } from '../storage/events.ts'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { Hex } from 'effect/encoding'
import { SqlClient } from 'effect/sql'
import { HttpServerRequest, HttpServerResponse as Response } from 'effect/http'
import type { SecretItem } from '@blob-1/contracts'
import { Settings, changed, now, problem } from '../shared/services.ts'
import { bytes } from '../shared/encoding.ts'
import { ok, rpc } from '../web/rpc.ts'
import { random, sha, token } from '../shared/crypto.ts'
import { Vault } from './vault.ts'

const validate = (name: string) =>
  /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,63}$/.test(name)
    ? Effect.void
    : Effect.fail(problem('Invalid secret name'))
export const secret = Effect.fn('secret')(function* (name: string) {
  const sql = yield* SqlClient.SqlClient
  const [row] = yield* sql<{ value: string }>`select value from secrets where name=${name}`
  if (!row) return yield* problem('Unknown secret')
  return yield* (yield* Vault).open(row.value)
})
const save = Effect.fn('save')(function* (name: string, value: string) {
  yield* validate(name)
  const sql = yield* SqlClient.SqlClient
  const ts = yield* now
  const sealed = yield* (yield* Vault).seal(value)
  yield* sql`insert into secrets values(${name},${sealed},${ts},${ts}) on conflict(name) do update set value=excluded.value,updated_at=excluded.updated_at`
  return ok
})
const publicUrl = Settings.pipe(
  Effect.map(s => s.publicUrl),
  Effect.filterOrFail(
    v => v !== null,
    () => problem('Set --public-url first'),
  ),
)
export const link = Effect.fn('link')(function* (name: string, label?: string) {
  yield* validate(name)
  const url = yield* publicUrl
  const sql = yield* SqlClient.SqlClient
  const ts = yield* now
  const id = 'req_' + Hex.encode(yield* random(24))
  const expiresAt = ts + 3600
  yield* sql`insert into secret_requests values(${yield* sha(bytes(id))},${name},${label ?? null},${expiresAt},${ts})`
  return { url: url + '/secret/' + id, expiresAt }
})
export const share = Effect.fn('share')(function* (
  name: string,
  path: string,
  label: string,
  ttl: number,
) {
  yield* publicUrl
  const sql = yield* SqlClient.SqlClient
  const vault = yield* Vault
  const fs = yield* FileSystem.FileSystem
  const file = (yield* Path.Path).resolve((yield* Settings).workspace, path)
  const value = path ? yield* fs.readFileString(file) : yield* secret(name)
  if (bytes(value).length > 65536) return yield* problem('File exceeds 64 KiB')
  const id = (yield* token).slice(0, 16)
  const key = 'shr_' + Hex.encode(yield* random(24))
  const ts = yield* now
  yield* sql`insert into secret_shares values(${yield* sha(bytes(key))},${id},${yield* vault.seal(key)},${name || 'file'},${label},${yield* vault.seal(value)},${ts + 60 * Math.min(1440, Math.max(1, ttl))},${ts})`
  if (path) yield* fs.remove(file)
  return '[share:' + id + ']'
})
export const expandShares = Effect.fn('expandShares')(function* (message: string) {
  const sql = yield* SqlClient.SqlClient
  let result = message
  for (const [match, id] of message.matchAll(/\[share:([\w-]+)\]/g)) {
    const [row] = yield* sql<{
      token: string
    }>`select token from secret_shares where id=${id ?? ''} and expires_at>${yield* now}`
    if (!row) return yield* problem('Unknown or expired share')
    result = result.replace(
      match,
      (yield* publicUrl) + '/reveal/' + (yield* (yield* Vault).open(row.token)),
    )
  }
  return result
})
export const secretList = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  return {
    publicUrl: (yield* Settings).publicUrl,
    secrets:
      yield* sql<SecretItem>`select name,created_at createdAt,updated_at updatedAt from secrets order by name`,
  }
})
export const secretRoutes = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const vault = yield* Vault
  return [
    rpc('secrets.list', () => secretList),
    rpc('secrets.set', p => save(p.name, p.value)),
    rpc('secrets.remove', p => sql`delete from secrets where name=${p.name}`.pipe(Effect.as(ok))),
    rpc('secrets.requestLink', p => link(p.name, p.label)),
    rpc('security.setPassword', p => vault.changePassword(p.currentPassword, p.newPassword)),
    rpc('security.rekey', p => vault.rekey(p.currentKey, p.newKey)),
  ] as const
})
const form = HttpServerRequest.schemaBodyUrlParams(Schema.Struct({ value: Schema.NonEmptyString }))
export const secretPage = Effect.fn('secretPage')(function* (id: string, reveal: boolean) {
  const req = yield* HttpServerRequest.HttpServerRequest
  const vault = yield* Vault
  yield* vault.unlocked
  const sql = yield* SqlClient.SqlClient
  const table = sql(reveal ? 'secret_shares' : 'secret_requests')
  const where = sql`where token_hash=${yield* sha(bytes(id))} and expires_at>${yield* now}`
  if (req.method === 'GET') {
    const [row] = yield* sql<{
      name: string
      label: string | null
    }>`select name,label from ${table} ${where}`
    if (!row) return yield* problem('Link expired or already used', 404)
    const title = (row.label || row.name).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
    return Response.html(
      `<!doctype html><meta name="referrer" content="no-referrer"><form method="post"><h2>${title}</h2>${reveal ? '' : '<input type="password" autocomplete="off" required name="value">'}<button>${reveal ? 'Reveal once' : 'Save'}</button></form>`,
    )
  }
  if (req.method !== 'POST') return yield* problem('Method not allowed', 405)
  const value = reveal ? '' : (yield* form).value
  const result = yield* sql.withTransaction(
    Effect.gen(function* () {
      const [row] = yield* sql<{
        name: string
        value: string
      }>`delete from ${table} ${where} returning *`
      if (!row) return yield* problem('Link expired or already used', 404)
      if (!reveal) yield* save(row.name, value)
      yield* event('secret', reveal ? 'opened' : 'saved', row.name)
      return reveal ? yield* vault.open(row.value) : 'Saved'
    }),
  )
  yield* changed('secrets')
  return Response.text(result, {
    headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
  })
})
