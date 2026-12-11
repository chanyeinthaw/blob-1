import { Effect } from 'effect'

import { BACKUP_TOOL_DESCRIPTION, Backups, BackupToolInput } from './lib/backups.ts'

const program = Effect.gen(function* () {
  const backups = yield* Backups

  yield* Agent.Tools.register({
    name: 'backup',
    description: BACKUP_TOOL_DESCRIPTION,
    scope: ['task'],
    input: BackupToolInput,
    run: backups.runTool,
  })

  yield* Effect.forkDetach(backups.scheduler)
  yield* Agent.Log.info('backups plugin registered')
})

export const main = program.pipe(Effect.provide(Backups.layer))
