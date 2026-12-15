import type { RequestPayload } from '@blob-1/contracts'
import { event } from '@blob-1/storage/events'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { Hex } from 'effect/encoding'
import { SecretStore } from '@blob-1/storage/secrets'
import { HttpServerRequest, HttpServerResponse as Response } from 'effect/http'
import { Settings, changed, now, problem, ok } from '@blob-1/shared'
import { bytes } from '@blob-1/shared/encoding'
import { random, sha, token } from '@blob-1/shared/crypto'
import { Vault } from './vault.ts'

const validate = (name: string) =>
  /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,63}$/.test(name)
    ? Effect.void
    : Effect.fail(problem('Invalid secret name'))
export const secret = Effect.fn('secret')(function* (name: string) {
  const db = yield* SecretStore
  const [row] = yield* db.get(name)
  if (!row) return yield* problem('Unknown secret')
  return yield* (yield* Vault).open(row.value)
})
const save = Effect.fn('save')(function* (name: string, value: string) {
  yield* validate(name)
  const db = yield* SecretStore
  const ts = yield* now
  const sealed = yield* (yield* Vault).seal(value)
  yield* db.put(name, sealed, ts)
  return ok
})
const publicUrl = Settings.pipe(
  Effect.map(s => s.publicUrl),
  Effect.filterOrFail(
    v => v !== null,
    () => problem('Set --public-url first'),
  ),
)
export const secretRequest = Effect.fn('secretRequest')(function* (name: string, label?: string) {
  yield* validate(name)
  const db = yield* SecretStore
  const ts = yield* now
  const id = 'req_' + Hex.encode(yield* random(24))
  const expiresAt = ts + 3600
  yield* db.request({
    hash: yield* sha(bytes(id)),
    name,
    label: label ?? null,
    expires: expiresAt,
    now: ts,
  })
  return { id, expiresAt }
})
export const link = Effect.fn('link')(function* (name: string, label?: string) {
  const url = yield* publicUrl
  const { id, expiresAt } = yield* secretRequest(name, label)
  return { url: url + '/secret/' + id, expiresAt }
})
export const share = Effect.fn('share')(function* (
  name: string,
  path: string,
  label: string,
  ttl: number,
) {
  yield* publicUrl
  const db = yield* SecretStore
  const vault = yield* Vault
  const fs = yield* FileSystem.FileSystem
  const file = (yield* Path.Path).resolve((yield* Settings).workspace, path)
  const value = path ? yield* fs.readFileString(file) : yield* secret(name)
  if (bytes(value).length > 65536) return yield* problem('File exceeds 64 KiB')
  const id = (yield* token).slice(0, 16)
  const key = 'shr_' + Hex.encode(yield* random(24))
  const ts = yield* now
  yield* db.share({
    hash: yield* sha(bytes(key)),
    id,
    token: yield* vault.seal(key),
    name: name || 'file',
    label,
    value: yield* vault.seal(value),
    expires: ts + 60 * Math.min(1440, Math.max(1, ttl)),
    now: ts,
  })
  if (path) yield* fs.remove(file)
  return '[share:' + id + ']'
})
export const expandShares = Effect.fn('expandShares')(function* (message: string) {
  const db = yield* SecretStore
  let result = message
  for (const [match, id] of message.matchAll(/\[share:([\w-]+)\]/g)) {
    const [row] = yield* db.shareToken(id ?? '', yield* now)
    if (!row) return yield* problem('Unknown or expired share')
    result = result.replace(
      match,
      (yield* publicUrl) + '/reveal/' + (yield* (yield* Vault).open(row.token)),
    )
  }
  return result
})
export const secretList = Effect.gen(function* () {
  const db = yield* SecretStore
  return {
    publicUrl: (yield* Settings).publicUrl,
    secrets: yield* db.list(),
  }
})
export const secretOperations = Effect.gen(function* () {
  const db = yield* SecretStore
  const vault = yield* Vault
  return {
    secretsList: () => secretList,
    secretsSet: (p: RequestPayload<'secrets.set'>) => save(p.name, p.value),
    secretsRemove: (p: RequestPayload<'secrets.remove'>) => db.remove(p.name).pipe(Effect.as(ok)),
    secretsRequestLink: (p: RequestPayload<'secrets.requestLink'>) => link(p.name, p.label),
    securitySetPassword: (p: RequestPayload<'security.setPassword'>) =>
      vault.changePassword(p.currentPassword, p.newPassword),
    securityRekey: (p: RequestPayload<'security.rekey'>) => vault.rekey(p.currentKey, p.newKey),
  }
})
const form = HttpServerRequest.schemaBodyUrlParams(Schema.Struct({ value: Schema.NonEmptyString }))
export const secretPage = Effect.fn('secretPage')(function* (id: string, reveal: boolean) {
  const req = yield* HttpServerRequest.HttpServerRequest
  const vault = yield* Vault
  yield* vault.unlocked
  const db = yield* SecretStore
  const hash = yield* sha(bytes(id))
  const ts = yield* now
  if (req.method === 'GET') {
    const [row] = yield* db.inspectLink(reveal, hash, ts)
    if (!row) return yield* problem('Link expired or already used', 404)
    const title = (row.label || row.name).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
    return Response.html(
      `<!doctype html><meta name="referrer" content="no-referrer"><form method="post"><h2>${title}</h2>${reveal ? '' : '<input type="password" autocomplete="off" required name="value">'}<button>${reveal ? 'Reveal once' : 'Save'}</button></form>`,
    )
  }
  if (req.method !== 'POST') return yield* problem('Method not allowed', 405)
  const value = reveal ? '' : (yield* form).value
  const result = yield* db.transaction(
    Effect.gen(function* () {
      const [row] = yield* db.consumeLink(reveal, hash, ts)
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
