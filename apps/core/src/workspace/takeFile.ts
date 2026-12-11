import { BunServices } from '@effect/platform-bun'
import { Effect, FileSystem } from 'effect'

import { invalid, ioError, joinWorkspacePath, notFound } from './internal.ts'

const MAX_TAKE_FILE_BYTES = 64 * 1024

export const takeFile = Effect.fn('Workspace.takeFile')(function* (
  workspace: string,
  path: string,
) {
  const fs = yield* FileSystem.FileSystem
  const fullPath = yield* joinWorkspacePath(workspace, path)
  const metadata = yield* fs.lstat(fullPath).pipe(Effect.mapError(() => notFound(fullPath)))
  if (metadata.type !== 'File') {
    return yield* invalid(`${fullPath} is not a regular file`)
  }

  const bytes = yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* fs.open(fullPath, { flag: 'r', noFollow: true })
      const buffer = new Uint8Array(MAX_TAKE_FILE_BYTES + 1)
      const bytesRead = yield* handle.read(buffer, { position: 0n })
      return buffer.slice(0, bytesRead)
    }).pipe(Effect.mapError(ioError)),
  )

  if (bytes.length > MAX_TAKE_FILE_BYTES) {
    return yield* invalid(`${fullPath} is larger than ${MAX_TAKE_FILE_BYTES / 1024} KiB`)
  }
  const content = yield* Effect.try({
    try: () => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes),
    catch: () => invalid(`${fullPath} is not UTF-8 text`),
  })
  yield* fs.remove(fullPath).pipe(Effect.mapError(ioError))
  return content
}, Effect.provide(BunServices.layer))
