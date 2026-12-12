import { Cause, Effect, FileSystem, Stream } from 'effect'
import { Aead } from 'effect/crypto'
import { encryptionKey, openLegacyArchive } from '../security/vault.ts'
import { random } from '../shared/crypto.ts'
import { problem } from '../shared/services.ts'

const magic = Buffer.from('BLOB1BAK\x02')
const nonce = (index: bigint) => {
  const value = Buffer.alloc(24)
  value.writeBigUInt64BE(index, 16)
  return value
}
export const seal = Effect.fn('Backup.seal')(function* (pass: string) {
  const salt = yield* random(16)
  const header = Buffer.concat([magic, salt])
  const key = yield* encryptionKey(pass, salt)
  const aead = yield* Aead.Aead
  let index = 0n
  const encrypt = Effect.fn('Backup.encryptFrame')(function* (chunk: Uint8Array) {
    const length = Buffer.alloc(4)
    length.writeUInt32BE(chunk.length)
    const ciphertext = yield* aead.encrypt(key, chunk, { nonce: nonce(index++), aad: header })
    return Buffer.concat([length, ciphertext])
  })
  return <E, R>(compressed: Stream.Stream<Uint8Array, E, R>) =>
    Stream.concat(
      Stream.succeed(header),
      compressed.pipe(Stream.concat(Stream.succeed(new Uint8Array())), Stream.mapEffect(encrypt)),
    )
})

const read = Effect.fn('Backup.read')(function* (input: FileSystem.File, size: number) {
  const buffer = Buffer.alloc(size)
  let offset = 0
  while (offset < size) {
    const count = yield* input.read(buffer.subarray(offset))
    if (!count) return yield* problem('Truncated backup')
    offset += count
  }
  return buffer
})
export const open = Effect.fn('Backup.open')(function* (file: string, pass: string) {
  const fs = yield* FileSystem.FileSystem
  const input = yield* fs.open(file)
  const header = yield* read(input, 25)
  if (header.subarray(0, 9).equals(Buffer.from('BLOB1BAK\x01')))
    return Stream.succeed(yield* openLegacyArchive(pass, yield* fs.readFile(file)))
  if (!header.subarray(0, 9).equals(magic)) return yield* problem('Invalid backup format')
  const key = yield* encryptionKey(pass, header.subarray(9))
  const aead = yield* Aead.Aead
  let index = 0n
  return Stream.fromEffectRepeat(
    Effect.gen(function* () {
      const length = (yield* read(input, 4)).readUInt32BE()
      if (length > 1024 * 1024) return yield* problem('Invalid encrypted frame length')
      const ciphertext = yield* read(input, length + 16)
      const plain = yield* aead
        .decrypt(key, ciphertext, { nonce: nonce(index++), aad: header })
        .pipe(Effect.mapError(() => problem('Incorrect encryption key or corrupt backup')))
      if (length) return plain
      if (yield* input.read(new Uint8Array(1))) return yield* problem('Trailing backup data')
      return yield* Cause.done()
    }),
  )
})
