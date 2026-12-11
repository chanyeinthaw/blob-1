import { Console, Effect, Path } from 'effect'
import { Command, Flag } from 'effect/cli'

import {
  CliInputError,
  hiddenPromptsAvailable,
  promptHidden,
  readStdin,
  stripOneTrailingNewline,
  validatePassphrase,
} from '../access/cliInput.ts'
import { rekeyDatabase } from './rekey.ts'

const environmentAppKey = process.env.BLOB_1_APP_KEY

const readCurrentKey = Effect.gen(function* () {
  if (environmentAppKey !== undefined)
    return yield* validatePassphrase(environmentAppKey, 'BLOB_1_APP_KEY')
  if (!hiddenPromptsAvailable()) {
    return yield* new CliInputError({ message: 'set BLOB_1_APP_KEY to the current key' })
  }
  return yield* validatePassphrase(
    yield* promptHidden('Current BLOB_1_APP_KEY: ', 'rekey cancelled'),
    'current BLOB_1_APP_KEY',
  )
})

const readNewKey = Effect.fn('readNewKey')(function* (newKeyStdin: boolean) {
  if (newKeyStdin || process.stdin.isTTY !== true) {
    return yield* validatePassphrase(
      stripOneTrailingNewline(yield* readStdin),
      'new BLOB_1_APP_KEY',
    )
  }
  const first = yield* promptHidden('New BLOB_1_APP_KEY: ', 'rekey cancelled')
  const confirm = yield* promptHidden('Confirm new BLOB_1_APP_KEY: ', 'rekey cancelled')
  if (first !== confirm) {
    return yield* new CliInputError({ message: 'new BLOB_1_APP_KEY confirmation did not match' })
  }
  return yield* validatePassphrase(first, 'new BLOB_1_APP_KEY')
})

export const rekeyCommand = (defaultDataDir: string) =>
  Command.make(
    'rekey',
    {
      dataDir: Flag.String('data-dir').pipe(Flag.withDefault(defaultDataDir)),
      newKeyStdin: Flag.Boolean('new-key-stdin').pipe(Flag.withDefault(false)),
    },
    Effect.fn('rekeyCommand')(function* ({ dataDir, newKeyStdin }) {
      const path = yield* Path.Path
      const currentKey = yield* readCurrentKey
      const newKey = yield* readNewKey(newKeyStdin)
      const summary = yield* rekeyDatabase({
        dataDir: path.resolve(dataDir),
        currentKey,
        newKey,
      })
      yield* Console.log(
        `rekeyed ${summary.databasePath} (${summary.reencryptedValues} secret value(s))`,
      )
      yield* Console.log('update BLOB_1_APP_KEY before starting serve')
    }),
  ).pipe(Command.withDescription('Re-encrypt the data directory with a new app key'))
