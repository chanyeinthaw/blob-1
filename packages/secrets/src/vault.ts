import { Config, Context, Effect, Layer, Redacted, Ref, Semaphore } from 'effect'
import { Aead, Kdf, Mac } from 'effect/crypto'
import { Base64 } from 'effect/encoding'
import { SecretStore } from '@blob-1/storage/secrets'
import { bytes, text } from '@blob-1/shared/encoding'
import { now, problem } from '@blob-1/shared'
import { random, sha, token } from '@blob-1/shared/crypto'

const cost = Kdf.argon2id({ memory: 19456, passes: 2, parallelism: 1 })
const derive = Effect.fn('derive')(function* (password: string, salt: Uint8Array) {
  if (!password || password.includes('\0')) return yield* problem('Invalid key or password')
  return yield* (yield* Kdf.Kdf).derive(cost, bytes(password), { salt, length: 32 })
})
export const encryptionKey = Effect.fn('encryptionKey')(function* (pass: string, salt: Uint8Array) {
  return yield* Aead.key(Aead.xchacha20Poly1305, yield* derive(pass, salt))
})
const encrypt = Effect.fn('encrypt')(function* (secret: Aead.Key, plain: Uint8Array) {
  const nonce = yield* random(24)
  const ciphertext = yield* (yield* Aead.Aead).encrypt(secret, plain, { nonce })
  return Buffer.concat([nonce, ciphertext])
})
const decrypt = Effect.fn('decrypt')(function* (secret: Aead.Key, sealed: Uint8Array) {
  return yield* (yield* Aead.Aead)
    .decrypt(secret, sealed.subarray(24), { nonce: sealed.subarray(0, 24) })
    .pipe(Effect.mapError(() => problem('Incorrect encryption key or corrupt data', 401)))
})
const magic = bytes('BLOB1BAK\x01')
export const openLegacyArchive = Effect.fn('openLegacyArchive')(function* (
  pass: string,
  data: Uint8Array,
) {
  if (!Buffer.from(data.subarray(0, 9)).equals(magic))
    return yield* problem('Invalid backup format')
  return yield* decrypt(yield* encryptionKey(pass, data.subarray(9, 25)), data.subarray(25))
})
const phc = (b: Uint8Array) => Base64.encode(b).replace(/=+$/, '')
const passwordHash = Effect.fn('passwordHash')(function* (pass: string) {
  if (!pass.trim()) return yield* problem('Password cannot be empty')
  const salt = yield* random(16)
  return `$argon2id$v=19$m=19456,t=2,p=1$${phc(salt)}$${phc(yield* derive(pass, salt))}`
})
const columns = {
  providers: ['api_key'],
  secrets: ['value'],
  secret_shares: ['token', 'value'],
  mcp_servers: ['env', 'headers'],
  mcp_tokens: ['credentials', 'registration'],
  mcp_oauth_states: ['state'],
  webhooks: ['token'],
  backup_config: ['secret_access_key'],
  messenger_tokens: ['token'],
}
const wrap = Effect.fn('wrap')(function* (k: Aead.Key, value: string) {
  return 'enc:v1:' + Base64.encode(yield* encrypt(k, bytes(value)))
})
const unwrap = Effect.fn('unwrap')(function* (k: Aead.Key, value: string) {
  if (!value.startsWith('enc:v1:')) return value
  return text(yield* decrypt(k, yield* Effect.fromResult(Base64.decode(value.slice(7)))))
})
const canary = 'blob-1 app key'
const lifetime = 30 * 86400
const vault = Effect.gen(function* () {
  const db = yield* SecretStore
  const lock = yield* Semaphore.make(1)
  const current = yield* Ref.make<{ key: Aead.Key; pass: Redacted.Redacted<string> } | null>(null)
  const unlocked = Ref.get(current).pipe(
    Effect.filterOrFail(
      v => v !== null,
      () => problem('Server is sealed', 423),
    ),
  )
  const seal = Effect.fn('Vault.seal')(function* (value: string) {
    return yield* wrap((yield* unlocked).key, value)
  })
  const open = Effect.fn('Vault.open')(function* (value: string) {
    return yield* unwrap((yield* unlocked).key, value)
  })
  const checkKey = Effect.fn('Vault.checkKey')(function* (pass: string, create: boolean) {
    const [row] = yield* db.appKey()
    if (!row && !create) return yield* problem('Run setup first', 409)
    const salt = row?.salt ?? (yield* random(16))
    const k = yield* encryptionKey(pass, salt)
    if (row && text(yield* decrypt(k, row.canary)) !== canary)
      return yield* problem('Invalid key', 401)
    if (!row) yield* db.initKey(salt, yield* encrypt(k, bytes(canary)))
    return k
  })
  const rewrite = Effect.fn('Vault.rewrite')(function* (old: Aead.Key, next: Aead.Key) {
    let count = 0
    for (const [table, fields] of Object.entries(columns)) {
      for (const field of fields) {
        const rows = yield* db.sealedRows(field, table)
        for (const row of rows) {
          if (table === 'mcp_servers' && row.value === '{}') continue
          if (old === next && row.value.startsWith('enc:v1:')) continue
          const value = yield* wrap(next, yield* unwrap(old, row.value))
          yield* db.replaceSealed({ table, field, value, id: row.id })
          count++
        }
      }
    }
    return count
  })
  const password = db.password().pipe(Effect.map(rows => rows[0]?.hash))
  const setPassword = Effect.fn('Vault.setPassword')(function* (pass: string) {
    const hash = yield* passwordHash(pass)
    yield* db.savePassword(hash)
    yield* db.resetSessions()
    return hash
  })
  const migrateProviderKeys = Effect.fn('Vault.migrateProviderKeys')(function* (k: Aead.Key) {
    const fields = yield* db.providerFields()
    if (!fields.some(f => f.name === 'api_key_env')) return
    if (!fields.some(f => f.name === 'api_key')) yield* db.addApiKey()
    for (const p of yield* db.legacyProviders()) {
      const value = yield* Config.Redacted(p.api_key_env)
      const sealed = yield* wrap(k, Redacted.value(value).trim())
      yield* db.upgradeProvider(sealed, p.id)
    }
    yield* db.dropLegacyKey()
  })
  const unlock = Effect.fn('Vault.unlock')(function* (
    pass: string,
    setup?: string,
    initial = false,
  ) {
    const k = yield* db.transaction(
      Effect.gen(function* () {
        if (setup !== undefined && (yield* password) && (yield* db.initialized()).length)
          return yield* problem('Already initialized', 409)
        const derived = yield* checkKey(pass, initial || setup !== undefined)
        yield* migrateProviderKeys(derived)
        yield* rewrite(derived, derived)
        if (setup !== undefined) yield* setPassword(setup)
        return derived
      }),
    )
    yield* Ref.set(current, { key: k, pass: Redacted.make(pass) })
  }, lock.withPermits(1))
  const rekey = Effect.fn('Vault.rekey')(function* (currentKey: string, newKey: string) {
    const result = yield* db.transaction(
      Effect.gen(function* () {
        const old = yield* checkKey(currentKey, false)
        const salt = yield* random(16)
        const next = yield* encryptionKey(newKey, salt)
        const reencryptedRows = yield* rewrite(old, next)
        yield* db.rotateKey(salt, yield* encrypt(next, bytes(canary)))
        return { next, reencryptedRows }
      }),
    )
    yield* Ref.set(current, { key: result.next, pass: Redacted.make(newKey) })
    return { reencryptedRows: result.reencryptedRows }
  }, lock.withPermits(1))
  const verify = Effect.fn('Vault.verify')(function* (pass: string) {
    yield* unlocked
    const hash = yield* password
    const [, scheme, version, params, salt, expected] = hash?.split('$') ?? []
    if (
      !hash ||
      scheme !== 'argon2id' ||
      version !== 'v=19' ||
      params !== 'm=19456,t=2,p=1' ||
      !salt ||
      !expected
    )
      return yield* problem('Invalid password record', 409)
    const actual = yield* derive(pass, Buffer.from(salt, 'base64'))
    if (!Mac.timingSafeEqual(actual, Buffer.from(expected, 'base64')))
      return yield* problem('Invalid password', 401)
    return hash
  })
  const login = Effect.fn('Vault.login')(function* (pass: string) {
    const hash = yield* verify(pass)
    const session = yield* token
    const digest = yield* sha(Buffer.from(session, 'hex'))
    const ts = yield* now
    const rows = yield* db.createSession({ digest, expires: ts + lifetime, now: ts, hash })
    if (!rows.length) return yield* problem('Password changed', 401)
    return session
  })
  const changePassword = Effect.fn('Vault.changePassword')(function* (old: string, next: string) {
    yield* verify(old)
    yield* setPassword(next)
    return { ok: true }
  }, db.transaction)
  const state = Effect.fn('Vault.state')(function* (session?: string) {
    if (!(yield* password) || !(yield* db.initialized()).length) return 'setup' as const
    if (!(yield* Ref.get(current))) return 'locked' as const
    if (!session || !/^[a-f0-9]{64}$/i.test(session)) return 'unauthenticated' as const
    const digest = yield* sha(Buffer.from(session, 'hex'))
    const ts = yield* now
    const [s] = yield* db.session(digest, ts)
    if (!s) return 'unauthenticated' as const
    if (s.renewed <= ts - 3600) yield* db.renewSession(ts + lifetime, ts, digest)
    return 'authenticated' as const
  })
  const logout = Effect.fn('Vault.logout')(function* (session: string) {
    yield* db.logout(yield* sha(Buffer.from(session, 'hex')))
  })
  const env = yield* Config.Redacted('BLOB_1_APP_KEY').pipe(Config.withDefault(Redacted.make('')))
  if (Redacted.value(env)) yield* unlock(Redacted.value(env), undefined, true)
  return { unlock, unlocked, login, logout, state, changePassword, rekey, seal, open }
})
export class Vault extends Context.Service<Vault, Effect.Success<typeof vault>>()(
  '@blob-1/secrets/vault',
) {
  static readonly layer = Layer.effect(Vault, vault)
}
