import { Cause, Console, Effect, FileSystem, Path } from 'effect'

const maxBytes = 10 * 1024 * 1024
const keep = 10

export const logFile = Effect.fn('logFile')(function* <A, E>(
  file: string,
  encode: (entry: A) => Effect.Effect<string, E>,
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  yield* fs.makeDirectory(path.dirname(file), { recursive: true, mode: 0o700 })
  let size = yield* fs.stat(file).pipe(
    Effect.map(info => Number(info.size)),
    Effect.orElseSucceed(() => 0),
  )
  let pending: A[] = []
  const rotate = Effect.gen(function* () {
    yield* fs.remove(`${file}.${keep}`, { force: true })
    for (let i = keep - 1; i >= 1; i--)
      if (yield* fs.exists(`${file}.${i}`)) yield* fs.rename(`${file}.${i}`, `${file}.${i + 1}`)
    yield* fs.rename(file, `${file}.1`)
    size = 0
  })
  const flush = Effect.gen(function* () {
    if (!pending.length) return
    const entries = pending
    pending = []
    const lines = yield* Effect.forEach(entries, encode)
    const chunk = lines.map(line => line + '\n').join('')
    const bytes = Buffer.byteLength(chunk)
    if (size > 0 && size + bytes > maxBytes) yield* rotate
    yield* fs.writeFileString(file, chunk, { flag: 'a', mode: 0o600 })
    size += bytes
  }).pipe(
    Effect.catchCause(cause =>
      Console.error(`Log write to ${file} failed: ${Cause.pretty(cause)}`),
    ),
  )
  yield* flush.pipe(Effect.delay('250 millis'), Effect.forever, Effect.forkScoped)
  yield* Effect.addFinalizer(() => flush)
  return {
    write: (entry: A) => {
      pending.push(entry)
    },
  }
})
