import { DateTime, Effect, Scope } from 'effect'
import { Settings } from '@blob-1/shared'
import { json } from '@blob-1/shared/encoding'
import { logFile } from '@blob-1/shared/logfile'

interface Entry {
  readonly line: string
  readonly at: DateTime.Utc
}

const encode = (entry: Entry) =>
  entry.line.startsWith('{')
    ? Effect.succeed(entry.line)
    : json({ timestamp: DateTime.formatIso(entry.at), message: entry.line })

export const extensionLogs = Effect.gen(function* () {
  const settings = yield* Settings
  const scope = yield* Scope.Scope
  const tails = new Map<string, string[]>()
  const files = new Map<string, Effect.Success<ReturnType<typeof logFile<Entry, unknown>>>>()
  const open = Effect.fn('ExtensionLogs.open')(function* (id: string) {
    if (files.has(id)) return
    const file = yield* logFile(`${settings.dataDir}/logs/extensions/${id}.ndjson`, encode).pipe(
      Scope.provide(scope),
    )
    files.set(id, file)
  })
  return {
    open,
    write: (id: string, line: string) => {
      tails.set(id, [...(tails.get(id) ?? []), line].slice(-200))
      files.get(id)?.write({ line, at: DateTime.nowUnsafe() })
    },
    tail: (id: string, lines: number) => (tails.get(id) ?? []).slice(-lines),
    clear: (id: string) => {
      tails.delete(id)
    },
  }
})
