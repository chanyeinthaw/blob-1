import { Effect } from 'effect'
import { Digest, SecureRandom } from 'effect/crypto'

const TOKEN_ALPHABET = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_'
const HANDLE_ALPHABET = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
const textEncoder = new TextEncoder()

const randomId = Effect.fnUntraced(function* (alphabet: string, size: number) {
  const random = yield* SecureRandom.SecureRandom
  const acceptable = Math.floor(256 / alphabet.length) * alphabet.length
  let id = ''
  while (id.length < size) {
    const bytes = yield* random.randomBytes(size)
    for (const byte of bytes) {
      if (byte < acceptable) id += alphabet[byte % alphabet.length]
      if (id.length === size) break
    }
  }
  return id
}, Effect.provide(SecureRandom.layerWebCrypto))

export const newSecretToken = Effect.fnUntraced(function* () {
  return `sec_${yield* randomId(TOKEN_ALPHABET, 43)}`
})

export const newShareHandle = Effect.fnUntraced(function* () {
  return `shr_${yield* randomId(HANDLE_ALPHABET, 16)}`
})

export const hashToken = Effect.fnUntraced(function* (token: string) {
  const digest = yield* Digest.Digest
  return yield* digest.digest(Digest.sha256, textEncoder.encode(token))
}, Effect.provide(Digest.layerWebCrypto))
