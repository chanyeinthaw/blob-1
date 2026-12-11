import { BunServices } from '@effect/platform-bun'
import { Clock, Effect, FileSystem, Path } from 'effect'
import type { Duration } from 'effect'

import { invalid, ioError } from './internal.ts'

let nextSecretNonce = 0

const nonceHex = Effect.fn('Workspace.nonceHex')(function* () {
  const nanos = yield* Clock.monotonicTimeNanos
  const nonce = nanos ^ BigInt(nextSecretNonce)
  nextSecretNonce += 1
  return (nonce & 0xffff_ffff_ffff_ffffn).toString(16).padStart(16, '0')
})

const writeNewFile = Effect.fn('Workspace.writeNewSecretFile')(function* (
  path: string,
  value: string,
) {
  const fs = yield* FileSystem.FileSystem
  yield* fs
    .writeFileString(path, value, { flag: 'wx', mode: 0o600 })
    .pipe(Effect.onError(() => fs.remove(path, { force: true }).pipe(Effect.ignore)))
})

export interface WriteSecretInput {
  readonly dir: string
  readonly name: string
  readonly value: string
  readonly ttl: Duration.Input
}

export const writeSecret = Effect.fn('Workspace.writeSecret')(function* ({
  dir,
  name,
  value,
  ttl,
}: WriteSecretInput) {
  if (name === '' || name.startsWith('.') || name.includes('/')) {
    return yield* invalid(`invalid secret name '${name}'`)
  }
  const fs = yield* FileSystem.FileSystem
  const pathService = yield* Path.Path
  const directory = pathService.resolve(dir)
  yield* fs
    .makeDirectory(directory, { recursive: true, mode: 0o700 })
    .pipe(Effect.mapError(ioError))
  const nonce = yield* nonceHex()
  const path = pathService.join(directory, `${name}.${nonce}`)
  yield* writeNewFile(path, value).pipe(Effect.mapError(ioError))

  const expire = Effect.gen(function* () {
    yield* Effect.sleep(ttl)
    yield* fs.remove(path).pipe(Effect.ignore)
  })
  yield* expire.pipe(Effect.forkDetach)
  return path
}, Effect.provide(BunServices.layer))
