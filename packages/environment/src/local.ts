import { Environment } from './environment.ts'
import { Layer, Effect, FileSystem, Path, Schema, Stream } from 'effect'
import { ChildProcess } from 'effect/process'
import { Settings, problem } from '@blob-1/shared'
import { text, clipBytes } from '@blob-1/shared/encoding'

const maxBytes = 50 * 1024
const maxLines = 2000
const readArgs = Schema.decodeUnknownEffect(
  Schema.Struct({
    path: Schema.String,
    offset: Schema.optional(Schema.Int.check(Schema.isGreaterThan(0))),
    limit: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  }),
)
const writeArgs = Schema.decodeUnknownEffect(
  Schema.Struct({ path: Schema.String, content: Schema.String }),
)
const editArgs = Schema.decodeUnknownEffect(
  Schema.Struct({
    path: Schema.String,
    edits: Schema.Array(
      Schema.Struct({ oldText: Schema.NonEmptyString, newText: Schema.String }),
    ).check(Schema.isMinLength(1)),
  }),
)
const shellArgs = Schema.decodeUnknownEffect(
  Schema.Struct({
    command: Schema.String,
    timeout: Schema.optional(
      Schema.Finite.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(2147483.647)),
    ),
  }),
)
const resolve = Effect.fn('Environment.resolve')(function* (file: string) {
  return (yield* Path.Path).resolve((yield* Settings).workspace, file)
})
const imageTypes = new Map([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.gif', 'image/gif'],
])
const read = Effect.fn('Environment.read')(function* (args: Schema.JsonObject) {
  const { path, offset = 1, limit = maxLines } = yield* readArgs(args)
  const fs = yield* FileSystem.FileSystem
  const data = yield* fs.readFile(yield* resolve(path))
  const mime = imageTypes.get((yield* Path.Path).extname(path).toLowerCase())
  if (mime) return { content: 'Read image file [' + mime + ']', images: [{ mime, data }] }
  if (data.includes(0)) return yield* problem('Cannot read binary file as text')
  const lines = text(data).split('\n')
  if (offset > lines.length) return yield* problem('Offset exceeds file length')
  const selected = lines.slice(offset - 1, offset - 1 + Math.min(maxLines, limit))
  const output = clipBytes(selected.join('\n'), maxBytes)
  const next = offset + output.split('\n').length
  return output + (next <= lines.length ? '\n[Continue with offset=' + next + ']' : '')
})
const write = Effect.fn('Environment.write')(function* (args: Schema.JsonObject) {
  const { path, content } = yield* writeArgs(args)
  const fs = yield* FileSystem.FileSystem
  const destination = yield* resolve(path)
  yield* fs.makeDirectory((yield* Path.Path).dirname(destination), { recursive: true })
  yield* fs.writeFileString(destination, content)
  return `Wrote ${Buffer.byteLength(content)} bytes to ${path}`
})
const edit = Effect.fn('Environment.edit')(function* (args: Schema.JsonObject) {
  const { path, edits } = yield* editArgs(args)
  const fs = yield* FileSystem.FileSystem
  const file = yield* resolve(path)
  const original = yield* fs.readFileString(file)
  const content = original.replaceAll('\r\n', '\n')
  const matches = yield* Effect.forEach(edits, ({ oldText, newText }) => {
    const before = oldText.replaceAll('\r\n', '\n')
    const index = content.indexOf(before)
    if (index < 0 || index !== content.lastIndexOf(before))
      return Effect.fail(problem('Each edit must match exactly once'))
    return Effect.succeed({
      index,
      end: index + before.length,
      replacement: newText.replaceAll('\r\n', '\n'),
    })
  })
  let end = 0,
    result = ''
  for (const m of matches.toSorted((a, b) => a.index - b.index)) {
    if (m.index < end) return yield* problem('Overlapping edits')
    result += content.slice(end, m.index) + m.replacement
    end = m.end
  }
  result += content.slice(end)
  if (content === result) return yield* problem('No changes made')
  yield* fs.writeFileString(
    file,
    original.includes('\r\n') ? result.replaceAll('\n', '\r\n') : result,
  )
  return 'Edited ' + path
})
const command = Effect.fn('Environment.command')(function* (cmd: string) {
  const { workspace, dataDir } = yield* Settings
  return yield* ChildProcess.make('bash', ['-c', cmd], {
    cwd: workspace,
    extendEnv: true,
    env: {
      BLOB_1_APP_KEY: undefined,
      BLOB_EXECUTABLE: process.execPath,
      BLOB_EXTENSIONS_DIR: dataDir + '/extensions',
    },
    killSignal: 'SIGKILL',
    stdin: 'ignore',
  })
})
const bash = Effect.fn('Environment.bash')(function* (args: Schema.JsonObject) {
  const { command: cmd, timeout } = yield* shellArgs(args)
  const fs = yield* FileSystem.FileSystem
  let tail = Buffer.alloc(0),
    full = '',
    size = 0
  const run = Effect.gen(function* () {
    const proc = yield* command(cmd)
    let file: FileSystem.File | undefined
    yield* proc.all.pipe(
      Stream.runForEach(chunk =>
        Effect.gen(function* () {
          size += chunk.length
          const next = Buffer.concat([tail, chunk])
          if (!file && (size > maxBytes || next.toString().split('\n').length > maxLines)) {
            full = yield* fs.makeTempFile({ prefix: 'blob-bash-' })
            file = yield* fs.open(full, { flag: 'w' })
            yield* file.writeAll(tail)
          }
          if (file) yield* file.writeAll(chunk)
          tail = next.subarray(Math.max(0, next.length - maxBytes))
        }),
      ),
    )
    return yield* proc.exitCode
  }).pipe(Effect.scoped)
  const status = timeout
    ? yield* run.pipe(
        Effect.timeoutOrElse({
          duration: timeout * 1000,
          orElse: () => Effect.succeed('timeout' as const),
        }),
      )
    : yield* run
  const output = tail.toString().split('\n').slice(-maxLines).join('\n')
  const note =
    status === 'timeout'
      ? `Command timed out after ${timeout} seconds`
      : status === 0
        ? ''
        : 'Command exited with code ' + status
  return [output, full ? 'Full output: ' + full : '', note].filter(Boolean).join('\n')
})
const localEnvironment = Effect.gen(function* () {
  const services =
    yield* Effect.context<Effect.Services<ReturnType<typeof bash> | ReturnType<typeof read>>>()
  const bind = <A, E extends { message: string }, R>(op: Effect.Effect<A, E, R>) =>
    op.pipe(
      Effect.provideContext(services),
      Effect.mapError(e => problem(e.message)),
    )
  return {
    read: (p: Schema.JsonObject) => bind(read(p)),
    write: (p: Schema.JsonObject) => bind(write(p)),
    edit: (p: Schema.JsonObject) => bind(edit(p)),
    bash: (p: Schema.JsonObject) => bind(bash(p)),
    command: (cmd: string) => bind(command(cmd)),
  }
})
export const LocalEnvironmentLive = Layer.effect(Environment, localEnvironment)
