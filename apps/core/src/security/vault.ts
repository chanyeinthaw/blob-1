import { Config, Context, Effect, Layer, Redacted, Ref, Semaphore } from 'effect'
import { Aead, Kdf, Mac } from 'effect/crypto'
import { Base64 } from 'effect/encoding'
import { SqlClient } from 'effect/sql'
import { bytes, text } from '../shared/encoding.ts'
import { now, problem } from '../shared/services.ts'
import { random, sha, token } from '../shared/crypto.ts'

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
  const sql = yield* SqlClient.SqlClient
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
    const [row] = yield* sql<{
      salt: Uint8Array
      canary: Uint8Array
    }>`select salt,canary from app_key`
    if (!row && !create) return yield* problem('Run setup first', 409)
    const salt = row?.salt ?? (yield* random(16))
    const k = yield* encryptionKey(pass, salt)
    if (row && text(yield* decrypt(k, row.canary)) !== canary)
      return yield* problem('Invalid key', 401)
    if (!row) yield* sql`insert into app_key values(1,${salt},${yield* encrypt(k, bytes(canary))})`
    return k
  })
  const rewrite = Effect.fn('Vault.rewrite')(function* (old: Aead.Key, next: Aead.Key) {
    let count = 0
    for (const [table, fields] of Object.entries(columns)) {
      for (const field of fields) {
        const col = sql(field)
        const rows = yield* sql<{
          id: number
          value: string
        }>`select rowid id,${col} value from ${sql(table)} where ${col} is not null`
        for (const row of rows) {
          if (table === 'mcp_servers' && row.value === '{}') continue
          if (old === next && row.value.startsWith('enc:v1:')) continue
          const value = yield* wrap(next, yield* unwrap(old, row.value))
          yield* sql`update ${sql(table)} set ${col}=${value} where rowid=${row.id}`
          count++
        }
      }
    }
    return count
  })
  const password = sql<{ hash: string }>`select hash from web_password`.pipe(
    Effect.map(rows => rows[0]?.hash),
  )
  const setPassword = Effect.fn('Vault.setPassword')(function* (pass: string) {
    const hash = yield* passwordHash(pass)
    yield* sql`insert or replace into web_password values(1,${hash})`
    yield* sql`delete from web_sessions`
    return hash
  })
  const migrateProviderKeys = Effect.fn('Vault.migrateProviderKeys')(function* (k: Aead.Key) {
    const fields = yield* sql<{ name: string }>`pragma table_info(providers)`
    if (!fields.some(f => f.name === 'api_key_env')) return
    if (!fields.some(f => f.name === 'api_key'))
      yield* sql`alter table providers add column api_key text`
    for (const p of yield* sql<{
      id: string
      api_key_env: string
    }>`select id,api_key_env from providers where api_key_env!=''`) {
      const value = yield* Config.Redacted(p.api_key_env)
      const sealed = yield* wrap(k, Redacted.value(value).trim())
      yield* sql`update providers set api_key=${sealed} where id=${p.id}`
    }
    yield* sql`alter table providers drop column api_key_env`
  })
  const unlock = Effect.fn('Vault.unlock')(function* (
    pass: string,
    setup?: string,
    initial = false,
  ) {
    const k = yield* sql.withTransaction(
      Effect.gen(function* () {
        if (setup !== undefined && (yield* password) && (yield* sql`select id from app_key`).length)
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
    const result = yield* sql.withTransaction(
      Effect.gen(function* () {
        const old = yield* checkKey(currentKey, false)
        const salt = yield* random(16)
        const next = yield* encryptionKey(newKey, salt)
        const reencryptedRows = yield* rewrite(old, next)
        yield* sql`update app_key set salt=${salt},canary=${yield* encrypt(next, bytes(canary))}`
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
    const rows =
      yield* sql`insert into web_sessions select ${digest},${ts + lifetime},${ts} where exists(select 1 from web_password where hash=${hash}) returning expires`
    if (!rows.length) return yield* problem('Password changed', 401)
    return session
  })
  const changePassword = Effect.fn('Vault.changePassword')(function* (old: string, next: string) {
    yield* verify(old)
    yield* setPassword(next)
    return { ok: true }
  }, sql.withTransaction)
  const state = Effect.fn('Vault.state')(function* (session?: string) {
    if (!(yield* password) || !(yield* sql`select id from app_key`).length) return 'setup' as const
    if (!(yield* Ref.get(current))) return 'locked' as const
    if (!session || !/^[a-f0-9]{64}$/i.test(session)) return 'unauthenticated' as const
    const digest = yield* sha(Buffer.from(session, 'hex'))
    const ts = yield* now
    const [s] = yield* sql<{
      renewed: number
    }>`select renewed from web_sessions where hash=${digest} and expires>${ts}`
    if (!s) return 'unauthenticated' as const
    if (s.renewed <= ts - 3600)
      yield* sql`update web_sessions set expires=${ts + lifetime},renewed=${ts} where hash=${digest}`
    return 'authenticated' as const
  })
  const logout = Effect.fn('Vault.logout')(function* (session: string) {
    yield* sql`delete from web_sessions where hash=${yield* sha(Buffer.from(session, 'hex'))}`
  })
  const env = yield* Config.Redacted('BLOB_1_APP_KEY').pipe(Config.withDefault(Redacted.make('')))
  if (Redacted.value(env)) yield* unlock(Redacted.value(env), undefined, true)
  return { unlock, unlocked, login, logout, state, changePassword, rekey, seal, open }
})
export class Vault extends Context.Service<Vault, Effect.Success<typeof vault>>()(
  '@blob-1/core/security/vault',
) {
  static readonly layer = Layer.effect(Vault, vault)
}
