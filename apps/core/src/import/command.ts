import { Console, Effect, Path } from 'effect'
import { Command, Flag } from 'effect/cli'

import { promptHidden, validatePassphrase } from '../access/cliInput.ts'
import { importRustData } from './import.ts'

const environmentAppKey = process.env.BLOB_1_APP_KEY

const readAppKey = Effect.gen(function* () {
  const raw = environmentAppKey ?? (yield* promptHidden('BLOB_1_APP_KEY: ', 'import cancelled'))
  return yield* validatePassphrase(raw, 'BLOB_1_APP_KEY')
})

export const importCommand = Command.make(
  'import',
  {
    fromDir: Flag.String('from'),
    dataDir: Flag.String('data-dir'),
  },
  Effect.fn('importCommand')(function* ({ dataDir, fromDir }) {
    const path = yield* Path.Path
    const appKey = yield* readAppKey
    const summary = yield* importRustData({
      fromDir: path.resolve(fromDir),
      dataDir: path.resolve(dataDir),
      appKey,
    })
    yield* Console.log(`imported ${summary.databasePath}`)
    yield* Console.log(`resealed ${summary.resealedValues} secret value(s)`)
    for (const note of summary.notes) yield* Console.log(note)
    yield* Console.log('per-table counts:')
    for (const { table, rows } of summary.counts) yield* Console.log(`  ${table}: ${rows}`)
  }),
).pipe(Command.withDescription('Import a legacy Rust data directory'))
