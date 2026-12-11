import { xchacha20poly1305 } from '@noble/ciphers/chacha.js'
import { randomBytes } from '@noble/ciphers/utils.js'
import { Brand, Effect, Schema } from 'effect'
import { Base64 } from 'effect/encoding'
import { argon2id } from 'hash-wasm'

const PREFIX = 'enc:v1:'
const CANARY_TEXT = 'blob-1 app key'
const KEY_LENGTH = 32
const SALT_LENGTH = 16
const NONCE_LENGTH = 24
const ARCHIVE_MAGIC = new Uint8Array([66, 76, 79, 66, 49, 66, 65, 75, 1])
const ARCHIVE_TAG_LENGTH = 16
const MEMORY_SIZE_KIB = 19 * 1024
const ITERATIONS = 2
const PARALLELISM = 1

const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder('utf-8', { fatal: true })
const CANARY = textEncoder.encode(CANARY_TEXT)

export const AppKey = Schema.String.pipe(
  Schema.check(
    Schema.isMinLength(1, { message: 'BLOB_1_APP_KEY cannot be empty' }),
    Schema.makeFilter(passphrase => !passphrase.includes('\0'), {
      message: 'BLOB_1_APP_KEY cannot contain NUL bytes',
    }),
  ),
  Schema.brand('@blob-1/core/store/crypto/AppKey'),
)
export type AppKey = typeof AppKey.Type

export type DerivedKey = Brand.Branded<Uint8Array, '@blob-1/core/store/crypto/DerivedKey'>
const makeDerivedKey = Brand.nominal<DerivedKey>()

export interface KeyRecord {
  readonly salt: Uint8Array
  readonly canary: Uint8Array
}

class KeyDerivationError extends Schema.TaggedError<
  KeyDerivationError,
  { readonly brand: unique symbol }
>()('KeyDerivationError', { message: Schema.String }) {}

export class SealError extends Schema.TaggedError<SealError, { readonly brand: unique symbol }>()(
  'SealError',
  {
    message: Schema.String,
  },
) {}

export class UnsealError extends Schema.TaggedError<
  UnsealError,
  { readonly brand: unique symbol }
>()('UnsealError', {
  message: Schema.String,
}) {}

class WrongAppKey extends Schema.TaggedError<WrongAppKey, { readonly brand: unique symbol }>()(
  'WrongAppKey',
  {},
) {}

const encryptBytes = (key: DerivedKey, plaintext: Uint8Array) =>
  Effect.try({
    try: () => {
      const nonce = randomBytes(NONCE_LENGTH)
      const ciphertext = xchacha20poly1305(key, nonce).encrypt(plaintext)
      const sealed = new Uint8Array(NONCE_LENGTH + ciphertext.length)
      sealed.set(nonce)
      sealed.set(ciphertext, NONCE_LENGTH)
      return sealed
    },
    catch: () => new SealError({ message: 'encryption failed' }),
  })

export const deriveKey = Effect.fn('deriveKey')(function* (appKey: AppKey, salt: Uint8Array) {
  const derived = yield* Effect.tryPromise({
    try: () =>
      argon2id({
        password: textEncoder.encode(appKey),
        salt,
        iterations: ITERATIONS,
        parallelism: PARALLELISM,
        memorySize: MEMORY_SIZE_KIB,
        hashLength: KEY_LENGTH,
        outputType: 'binary',
      }),
    catch: () => new KeyDerivationError({ message: 'argon2id key derivation failed' }),
  })
  return makeDerivedKey(derived)
})

export const seal = Effect.fn('seal')(function* (key: DerivedKey, plaintext: string) {
  const sealed = yield* encryptBytes(key, textEncoder.encode(plaintext))
  return `${PREFIX}${Base64.encode(sealed)}`
})

export const unseal = Effect.fn('unseal')(function* (key: DerivedKey, stored: string) {
  if (!stored.startsWith(PREFIX)) {
    return yield* new UnsealError({ message: 'stored secret is not sealed' })
  }

  const bytes = yield* Effect.fromResult(Base64.decode(stored.slice(PREFIX.length))).pipe(
    Effect.mapError(() => new UnsealError({ message: 'stored secret is malformed' })),
  )
  if (bytes.length < NONCE_LENGTH) {
    return yield* new UnsealError({ message: 'stored secret is malformed' })
  }

  const plaintext = yield* Effect.try({
    try: () =>
      xchacha20poly1305(key, bytes.subarray(0, NONCE_LENGTH)).decrypt(bytes.subarray(NONCE_LENGTH)),
    catch: () => new UnsealError({ message: 'failed to decrypt a stored secret' }),
  })

  return yield* Effect.try({
    try: () => textDecoder.decode(plaintext),
    catch: () => new UnsealError({ message: 'stored secret is malformed' }),
  })
})

const startsWithBytes = (bytes: Uint8Array, prefix: Uint8Array) =>
  bytes.length >= prefix.length && prefix.every((byte, index) => bytes[index] === byte)

export const sealArchive = Effect.fn('sealArchive')(function* (
  appKey: AppKey,
  plaintext: Uint8Array,
) {
  const salt = yield* Effect.try({
    try: () => randomBytes(SALT_LENGTH),
    catch: () => new SealError({ message: 'failed to generate random salt' }),
  })
  const key = yield* deriveKey(appKey, salt)
  const sealed = yield* encryptBytes(key, plaintext)
  const archive = new Uint8Array(ARCHIVE_MAGIC.length + SALT_LENGTH + sealed.length)
  archive.set(ARCHIVE_MAGIC)
  archive.set(salt, ARCHIVE_MAGIC.length)
  archive.set(sealed, ARCHIVE_MAGIC.length + SALT_LENGTH)
  return archive
})

export const openArchive = Effect.fn('openArchive')(function* (
  appKey: AppKey,
  archive: Uint8Array,
) {
  if (!startsWithBytes(archive, ARCHIVE_MAGIC)) {
    return yield* new UnsealError({ message: 'not a blob-1 backup archive' })
  }
  const minimum = ARCHIVE_MAGIC.length + SALT_LENGTH + NONCE_LENGTH + ARCHIVE_TAG_LENGTH
  if (archive.length < minimum) {
    return yield* new UnsealError({ message: 'backup archive is truncated' })
  }
  const saltStart = ARCHIVE_MAGIC.length
  const bodyStart = saltStart + SALT_LENGTH
  const key = yield* deriveKey(appKey, archive.subarray(saltStart, bodyStart))
  return yield* Effect.try({
    try: () =>
      xchacha20poly1305(key, archive.subarray(bodyStart, bodyStart + NONCE_LENGTH)).decrypt(
        archive.subarray(bodyStart + NONCE_LENGTH),
      ),
    catch: () =>
      new UnsealError({
        message: 'cannot decrypt backup archive (wrong BLOB_1_APP_KEY or corrupted data)',
      }),
  })
})

export const createKeyRecord = Effect.fn('createKeyRecord')(function* (appKey: AppKey) {
  const salt = yield* Effect.try({
    try: () => randomBytes(SALT_LENGTH),
    catch: () => new SealError({ message: 'failed to generate random salt' }),
  })
  const key = yield* deriveKey(appKey, salt)
  const canary = yield* encryptBytes(key, CANARY)
  return { salt, canary }
})

export const verifyKeyRecord = Effect.fn('verifyKeyRecord')(function* (
  appKey: AppKey,
  record: KeyRecord,
) {
  const key = yield* deriveKey(appKey, record.salt)
  const plaintext = yield* Effect.try({
    try: () =>
      xchacha20poly1305(key, record.canary.subarray(0, NONCE_LENGTH)).decrypt(
        record.canary.subarray(NONCE_LENGTH),
      ),
    catch: () => new WrongAppKey(),
  })

  if (
    plaintext.length !== CANARY.length ||
    plaintext.some((byte, index) => byte !== CANARY[index])
  ) {
    return yield* new WrongAppKey()
  }
  return key
})
