import { Console, Effect, FileSystem, Layer, Schema } from 'effect'
import { SqlClient } from 'effect/sql'

import { serveLayer } from '../serve/index.ts'
import { AppKey, verifyKeyRecord } from '../store/crypto.ts'
import { openDatabase } from '../store/openDatabase.ts'
import { readKeyFrame } from './keyFrame.ts'
import { databasePath, serveSocketPath } from './paths.ts'

export interface ServeChildOptions {
  readonly dataDir: string
  readonly distDir: string
  readonly skillsDir: string
  readonly publicUrl: URL | undefined
}

interface KeyRow {
  readonly salt: Uint8Array
  readonly canary: Uint8Array
}

export class ServeChildError extends Schema.TaggedError<
  ServeChildError,
  { readonly brand: unique symbol }
>()('ServeChildError', { message: Schema.String }) {}

const serveChildError = (message: string) => new ServeChildError({ message })

const decodeAppKey = Schema.decodeUnknownEffect(AppKey)

const openAndVerifyKey = (dataDir: string, encodedKey: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const appKey = yield* decodeAppKey(encodedKey)
      const sql = yield* SqlClient.SqlClient
      const rows = yield* sql<KeyRow>`
        SELECT salt, canary FROM app_key
        WHERE id = 1
      `.pipe(Effect.mapError(() => serveChildError('failed to read the app key record')))
      const record = rows[0]
      if (record === undefined) {
        return yield* serveChildError('serve started before setup created the app key record')
      }
      const key = yield* verifyKeyRecord(appKey, record)
      return { appKey, key }
    }).pipe(Effect.provide(openDatabase(databasePath(dataDir)))),
  )

export const runServeChild = Effect.fn('runServeChild')(function* (options: ServeChildOptions) {
  const encodedKey = yield* Effect.promise(() => readKeyFrame())
  if (encodedKey === undefined) {
    return yield* serveChildError('serve did not receive a valid app-key frame')
  }
  const verified = yield* openAndVerifyKey(options.dataDir, encodedKey)
  const socketPath = serveSocketPath(options.dataDir)
  const fs = yield* FileSystem.FileSystem
  yield* fs.remove(socketPath, { force: true }).pipe(Effect.ignore)
  yield* Console.log(`unlocked pid=${process.pid}`)
  return yield* Layer.launch(
    serveLayer({
      dataDir: options.dataDir,
      distDir: options.distDir,
      skillsDir: options.skillsDir,
      publicUrl: options.publicUrl,
      unix: socketPath,
      key: verified.key,
      appKey: verified.appKey,
    }),
  )
}, Effect.scoped)
