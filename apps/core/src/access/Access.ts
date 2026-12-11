import { randomBytes } from '@noble/ciphers/utils.js'
import { Clock, Context, Effect, Layer, Result, Schema } from 'effect'
import { Digest } from 'effect/crypto'
import { Hex } from 'effect/encoding'
import { argon2id, argon2Verify } from 'hash-wasm'
import { SqlClient, SqlError } from 'effect/sql'

import type { AppKey } from '../store/crypto.ts'
import { createKeyRecord, verifyKeyRecord } from '../store/crypto.ts'

const PASSWORD_MEMORY_SIZE_KIB = 19 * 1024
const PASSWORD_ITERATIONS = 2
const PASSWORD_PARALLELISM = 1
const PASSWORD_HASH_LENGTH = 32
const PASSWORD_SALT_LENGTH = 16

const SESSION_LIFETIME_SECONDS = 30 * 86400
const SESSION_COOKIE = 'blob_session'

export const WebPassword = Schema.String.pipe(
  Schema.check(Schema.isMinLength(1, { message: 'password cannot be empty' })),
  Schema.brand('@blob-1/core/access/WebPassword'),
)
export type WebPassword = typeof WebPassword.Type

export class AccessError extends Schema.TaggedError<
  AccessError,
  { readonly brand: unique symbol }
>()('AccessError', { operation: Schema.String, message: Schema.String, cause: Schema.Unknown }) {}

class KeyAlreadyExists extends Schema.TaggedError<
  KeyAlreadyExists,
  { readonly brand: unique symbol }
>()('KeyAlreadyExists', { message: Schema.String }) {}

type SignInResult =
  | { readonly type: 'missing-password' }
  | { readonly type: 'wrong-password' }
  | { readonly type: 'signed-in'; readonly token: string }

interface AuthenticatedSession {
  readonly token: string
}

export interface AccessService {
  readonly hasKeyRecord: Effect.Effect<boolean, AccessError>
  readonly setup: (
    appKey: AppKey,
    password: WebPassword,
  ) => Effect.Effect<void, AccessError | KeyAlreadyExists>
  readonly signIn: (password: string) => Effect.Effect<SignInResult, AccessError>
  readonly authenticate: (
    cookieHeader: string | undefined,
  ) => Effect.Effect<AuthenticatedSession | undefined, AccessError>
  readonly logout: (cookieHeader: string | undefined) => Effect.Effect<void, AccessError>
  readonly verifyAppKey: (appKey: AppKey) => Effect.Effect<boolean, AccessError>
  readonly publicUrl: Effect.Effect<string | undefined, AccessError>
  readonly setPublicUrl: (url: string) => Effect.Effect<void, AccessError>
}

export class Access extends Context.Service<Access, AccessService>()(
  '@blob-1/core/access/Access',
) {}

interface KeyRow {
  readonly salt: Uint8Array
  readonly canary: Uint8Array
}

interface PasswordRow {
  readonly hash: string
}

interface ExistsRow {
  readonly valid: number
}

interface PublicUrlRow {
  readonly url: string
}

const accessError = (operation: string) => (cause: unknown) =>
  new AccessError({
    operation,
    message: cause instanceof Error ? cause.message : String(cause),
    cause,
  })

const sqlCause = (error: SqlError.SqlError) =>
  error.reason.cause === undefined ? error : error.reason.cause

const sqlAccess = <A>(operation: string, query: Effect.Effect<A, SqlError.SqlError>) =>
  query.pipe(Effect.mapError(error => accessError(operation)(sqlCause(error))))

const unexpected = (operation: string) => (cause: { readonly message: string }) =>
  new AccessError({ operation, message: cause.message, cause })

const nowSeconds = Clock.currentTimeMillis.pipe(Effect.map(ms => Math.floor(ms / 1000)))

const hashPassword = (password: WebPassword) =>
  Effect.tryPromise({
    try: () =>
      argon2id({
        password,
        salt: randomBytes(PASSWORD_SALT_LENGTH),
        iterations: PASSWORD_ITERATIONS,
        parallelism: PASSWORD_PARALLELISM,
        memorySize: PASSWORD_MEMORY_SIZE_KIB,
        hashLength: PASSWORD_HASH_LENGTH,
        outputType: 'encoded',
      }),
    catch: accessError('Access.hashPassword'),
  })

const verifyPassword = (password: string, hash: string) =>
  Effect.promise(() => argon2Verify({ password, hash }).catch(() => false))

const sessionToken = () => Hex.encode(randomBytes(32))

const sessionTokenFromCookie = (cookieHeader: string | undefined) => {
  if (cookieHeader === undefined) return undefined
  for (const part of cookieHeader.split(';')) {
    const separator = part.indexOf('=')
    if (separator < 0) continue
    if (part.slice(0, separator).trim() === SESSION_COOKIE) {
      return part.slice(separator + 1)
    }
  }
  return undefined
}

export const sessionCookie = (token: string, secure: boolean) =>
  `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_LIFETIME_SECONDS}${secure ? '; Secure' : ''}`

export const clearSessionCookie = `${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`

const readKeyRecord = (sql: SqlClient.SqlClient) =>
  sqlAccess('Access.keyRecord', sql<KeyRow>`SELECT salt, canary FROM app_key WHERE id = 1`).pipe(
    Effect.map(rows => rows[0]),
  )

const makeAccess = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const digest = yield* Digest.Digest

  const hashSessionToken = (token: string) => {
    if (!/^[0-9a-fA-F]{64}$/.test(token)) return Effect.undefined
    const raw = Hex.decode(token)
    if (Result.isFailure(raw)) return Effect.undefined
    return Effect.map(digest.digest(Digest.sha256, raw.success), bytes => bytes)
  }

  const hasKeyRecord = readKeyRecord(sql).pipe(Effect.map(row => row !== undefined))

  const setup = Effect.fn('Access.setup')(function* (appKey: AppKey, password: WebPassword) {
    const existing = yield* readKeyRecord(sql)
    if (existing !== undefined) {
      return yield* new KeyAlreadyExists({ message: 'setup has already been completed' })
    }
    const record = yield* createKeyRecord(appKey).pipe(Effect.mapError(unexpected('Access.setup')))
    const passwordHash = yield* hashPassword(password)
    yield* sqlAccess(
      'Access.setup',
      sql.withTransaction(
        Effect.gen(function* () {
          yield* sql`
            INSERT INTO app_key (id, salt, canary)
            VALUES (1, ${record.salt}, ${record.canary})
          `
          yield* sql`
            INSERT INTO web_password (id, hash) VALUES (1, ${passwordHash})
            ON CONFLICT (id) DO UPDATE SET hash = excluded.hash
          `
          yield* sql`DELETE FROM web_sessions`
        }),
      ),
    )
  })

  const signIn = Effect.fn('Access.signIn')(function* (password: string) {
    const rows = yield* sqlAccess(
      'Access.signIn.password',
      sql<PasswordRow>`SELECT hash FROM web_password WHERE id = 1`,
    )
    const row = rows[0]
    if (row === undefined) return { type: 'missing-password' } as const
    const valid = yield* verifyPassword(password, row.hash)
    if (!valid) return { type: 'wrong-password' } as const

    const token = sessionToken()
    const hash = yield* hashSessionToken(token)
    if (hash === undefined) {
      return yield* new AccessError({
        operation: 'Access.signIn',
        message: 'generated session token was malformed',
        cause: undefined,
      })
    }
    const now = yield* nowSeconds
    const expires = now + SESSION_LIFETIME_SECONDS
    const inserted = yield* sqlAccess(
      'Access.signIn.createSession',
      sql<{ readonly hash: Uint8Array }>`
        INSERT INTO web_sessions SELECT ${hash}, ${expires}, ${now}
        WHERE EXISTS(SELECT 1 FROM web_password WHERE id = 1 AND hash = ${row.hash})
        RETURNING hash
      `,
    )
    return inserted.length === 1
      ? ({ type: 'signed-in', token } as const)
      : ({ type: 'wrong-password' } as const)
  })

  const authenticate = Effect.fn('Access.authenticate')(function* (
    cookieHeader: string | undefined,
  ) {
    const token = sessionTokenFromCookie(cookieHeader)
    if (token === undefined) return undefined
    const hash = yield* hashSessionToken(token)
    if (hash === undefined) return undefined
    const now = yield* nowSeconds
    const valid = yield* sqlAccess(
      'Access.authenticate',
      sql.withTransaction(
        Effect.gen(function* () {
          yield* sql`
            DELETE FROM web_sessions
            WHERE hash = ${hash} AND expires <= ${now}
          `
          const rows = yield* sql<ExistsRow>`
            SELECT EXISTS(SELECT 1 FROM web_sessions WHERE hash = ${hash} AND expires > ${now}) AS valid
          `
          if (rows[0]?.valid !== 1) return false
          yield* sql`
            UPDATE web_sessions SET expires = ${now + SESSION_LIFETIME_SECONDS}, renewed = ${now}
            WHERE hash = ${hash} AND renewed <= ${now} - 3600
          `
          return true
        }),
      ),
    )
    return valid ? { token } : undefined
  })

  const logout = Effect.fn('Access.logout')(function* (cookieHeader: string | undefined) {
    const token = sessionTokenFromCookie(cookieHeader)
    if (token === undefined) return
    const hash = yield* hashSessionToken(token)
    if (hash === undefined) return
    yield* sqlAccess('Access.logout', sql`DELETE FROM web_sessions WHERE hash = ${hash}`)
  })

  const verifyAppKey = Effect.fn('Access.verifyAppKey')(function* (appKey: AppKey) {
    const record = yield* readKeyRecord(sql)
    if (record === undefined) return false
    return yield* verifyKeyRecord(appKey, record).pipe(
      Effect.as(true),
      Effect.catchTag('WrongAppKey', () => Effect.succeed(false)),
      Effect.mapError(unexpected('Access.verifyAppKey')),
    )
  })

  const publicUrl = sqlAccess(
    'Access.publicUrl',
    sql<PublicUrlRow>`SELECT url FROM public_url WHERE id = 1`,
  ).pipe(Effect.map(rows => rows[0]?.url))

  const setPublicUrl = Effect.fn('Access.setPublicUrl')(function* (url: string) {
    yield* sqlAccess(
      'Access.setPublicUrl',
      sql`
        INSERT INTO public_url (id, url) VALUES (1, ${url})
        ON CONFLICT (id) DO UPDATE SET url = excluded.url
      `,
    )
  })

  return Access.of({
    hasKeyRecord,
    setup,
    signIn,
    authenticate,
    logout,
    verifyAppKey,
    publicUrl,
    setPublicUrl,
  })
})

export const accessLayer = Layer.effect(Access, makeAccess).pipe(
  Layer.provide(Digest.layerWebCrypto),
)
