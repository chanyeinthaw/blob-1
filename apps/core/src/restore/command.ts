import { Console, Effect, Path } from 'effect'
import { Command, Flag } from 'effect/cli'

import {
  CliInputError,
  hiddenPromptsAvailable,
  promptHidden,
  validatePassphrase,
} from '../access/cliInput.ts'
import { restoreBackup } from './restore.ts'

const environmentAppKey = process.env.BLOB_1_APP_KEY

const readAppKey = Effect.gen(function* () {
  if (environmentAppKey !== undefined)
    return yield* validatePassphrase(environmentAppKey, 'BLOB_1_APP_KEY')
  if (!hiddenPromptsAvailable()) {
    return yield* new CliInputError({ message: 'set BLOB_1_APP_KEY to the backup key' })
  }
  return yield* validatePassphrase(
    yield* promptHidden('BLOB_1_APP_KEY: ', 'restore cancelled'),
    'BLOB_1_APP_KEY',
  )
})

export const restoreCommand = (defaultDataDir: string) =>
  Command.make(
    'restore',
    {
      dataDir: Flag.String('data-dir').pipe(Flag.withDefault(defaultDataDir)),
      archivePath: Flag.String('from'),
    },
    Effect.fn('restoreCommand')(function* ({ archivePath, dataDir }) {
      const path = yield* Path.Path
      const appKey = yield* readAppKey
      const archive = path.resolve(archivePath)
      const summary = yield* restoreBackup({
        dataDir: path.resolve(dataDir),
        archivePath: archive,
        appKey,
      })
      yield* Console.log(`restored ${summary.databasePath} from ${archive}`)
      yield* Console.log(
        `backup created at unix ${summary.createdAt}; database sha256 ${summary.databaseSha256} (${summary.databaseBytes} bytes)`,
      )
    }),
  ).pipe(Command.withDescription('Restore an encrypted backup archive'))
