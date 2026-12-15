import { BunStream } from '@effect/platform-bun'
import { Config, Cause, Effect, FileSystem, Path, Queue, Schema, Stream } from 'effect'
import * as NodeWorkerThreads from 'node:worker_threads'
import { readManifest } from '../runtime/manifest.ts'
import { Settings, problem, type Problem } from '@blob-1/shared'

export const threadBundle = Effect.fn('Thread.bundle')(function* (id: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const metadata = yield* readManifest(id)
  if (!metadata.version) return yield* problem('Thread extension requires manifest.json')
  const { dir } = metadata
  const entry = path.join(dir, 'extension.mjs')
  if ((yield* fs.stat(entry)).type !== 'File') return yield* problem('Expected a file at ' + entry)
  return { entry, ...metadata }
})

const frame = Schema.is(Schema.JsonObject)
export const openThread = Effect.fn('Thread.open')(function* (
  id: string,
  log: (line: string) => void,
) {
  const { entry } = yield* threadBundle(id)
  const settings = yield* Settings
  const path = yield* Path.Path
  const env = {
    BLOB_EXTENSION_ID: id,
    BLOB_EXTENSION_DATA_DIR: path.join(settings.dataDir, 'extension-data', id),
    BLOB_EXECUTABLE: process.execPath,
    BLOB_1_BROWSER: yield* Config.String('BLOB_1_BROWSER').pipe(Config.withDefault('')),
  }
  const queue = yield* Queue.unbounded<Schema.JsonObject, Problem | Cause.Done>()
  const fail = (message: string) => Queue.failCauseUnsafe(queue, Cause.fail(problem(message)))
  const thread = yield* Effect.acquireRelease(
    Effect.try({
      try: () => {
        const worker = new NodeWorkerThreads.Worker(entry, {
          stdout: true,
          stderr: true,
          execArgv: [],
          env,
        })
        worker.on('message', (value: Schema.Json) => {
          if (frame(value)) Queue.offerUnsafe(queue, value)
          else fail('Expected an extension protocol object')
        })
        worker.on('error', error => fail(error.message))
        worker.on('exit', code => {
          log('exit ' + code)
          Queue.endUnsafe(queue)
        })
        return worker
      },
      catch: e => problem(String(e)),
    }),
    worker => Effect.promise(() => worker.terminate()),
  )
  for (const output of [thread.stdout, thread.stderr])
    yield* BunStream.fromReadable({ evaluate: () => output }).pipe(
      Stream.decodeText(),
      Stream.splitLines,
      Stream.runForEach(line => Effect.sync(() => log(line))),
      Effect.forkScoped,
    )
  return {
    frames: Stream.fromQueue(queue),
    send: (message: Schema.JsonObject) =>
      Effect.try({
        try: () => thread.postMessage(message, []),
        catch: e => problem(String(e)),
      }),
    close: Queue.end(queue).pipe(Effect.asVoid),
  }
})
