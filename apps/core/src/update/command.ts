import { Console, Effect, Path } from 'effect'
import { Command, Flag } from 'effect/cli'

import { CliInputError } from '../access/cliInput.ts'
import { compiledExecutable } from '../executable.ts'
import { VERSION } from '../version.ts'
import { makeUpdateService } from './UpdateService.ts'
import { parseVersion, type Channel } from './version.ts'

const parseChannel = (value: string) => {
  if (value === 'latest' || value === 'stable') return Effect.succeed(value as Channel)
  return Effect.fail(new CliInputError({ message: `invalid --channel '${value}'` }))
}

export const updateCommand = (defaultDataDir: string) =>
  Command.make(
    'update',
    {
      channel: Flag.String('channel').pipe(Flag.withDefault('latest')),
      check: Flag.Boolean('check').pipe(Flag.withDefault(false)),
      allowDowngrade: Flag.Boolean('allow-downgrade').pipe(Flag.withDefault(false)),
      version: Flag.optional(Flag.String('to')),
      dataDir: Flag.String('data-dir').pipe(Flag.withDefault(defaultDataDir)),
    },
    Effect.fn('updateCommand')(function* ({
      allowDowngrade,
      channel: rawChannel,
      check,
      dataDir,
      version,
    }) {
      if (!compiledExecutable) {
        return yield* new CliInputError({
          message: 'self-update is only available in the compiled blob-1 binary',
        })
      }
      const channel = yield* parseChannel(rawChannel)
      const path = yield* Path.Path
      const service = yield* makeUpdateService(path.resolve(dataDir), VERSION)
      const explicit = version._tag === 'Some' ? version.value : undefined
      if (explicit !== undefined) {
        const valid = yield* Effect.try({
          try: () => {
            parseVersion(explicit)
            return true
          },
          catch: () => new CliInputError({ message: `invalid version '${explicit}'` }),
        }).pipe(Effect.orElseSucceed(() => false))
        if (!valid) {
          return yield* new CliInputError({ message: `invalid version '${explicit}'` })
        }
      }
      if (check) {
        const result = yield* service.check(channel)
        if (result.updateAvailable) {
          yield* Console.log(
            `update available: ${result.currentVersion} -> ${result.targetVersion}` +
              (result.alreadyInstalled ? ' (already downloaded)' : ''),
          )
        } else {
          yield* Console.log(
            `blob-1 ${result.currentVersion} is up to date on the ${channel} channel`,
          )
        }
        return
      }
      const result = yield* service.apply(channel, explicit, allowDowngrade)
      switch (result.status) {
        case 'committed':
          yield* Console.log(`updated to ${result.targetVersion}`)
          return
        case 'current':
          yield* Console.log(`blob-1 ${result.targetVersion} is already active`)
          return
        case 'staged':
          yield* Console.log(
            `staged ${result.targetVersion}; it will be applied the next time the instance is unlocked`,
          )
          return
        case 'rolled-back':
          return yield* new CliInputError({
            message: `update to ${result.targetVersion} rolled back: ${result.reason ?? 'no reason given'}`,
          })
        case 'rejected':
          return yield* new CliInputError({
            message: `update rejected: ${result.reason ?? 'no reason given'}`,
          })
        default:
          return yield* new CliInputError({
            message: `update failed: ${result.reason ?? 'no reason given'}`,
          })
      }
    }),
  ).pipe(Command.withDescription('Self-update the blob-1 binary'))
