import type { RequestPayload } from '@blob-1/contracts'
import { Effect } from 'effect'

import type { HandlerDeps } from './typesInternal.ts'

const backupError = (error: { readonly message: string }) => error.message

export const getBackup = (deps: HandlerDeps) => () =>
  deps.backups.state.pipe(Effect.mapError(backupError))

export const saveBackup = (deps: HandlerDeps) =>
  Effect.fn('WebApi.saveBackup')(function* (payload: RequestPayload<'backup.save'>) {
    return yield* deps.backups.save(payload).pipe(Effect.mapError(backupError))
  })

export const clearBackup = (deps: HandlerDeps) => () =>
  deps.backups.clear.pipe(Effect.mapError(backupError))

export const testBackup = (deps: HandlerDeps) => () =>
  deps.backups.test.pipe(Effect.mapError(backupError), Effect.as({ ok: true as const }))

export const runBackup = (deps: HandlerDeps) => () =>
  deps.backups.run.pipe(Effect.mapError(backupError))

export const listBackups = (deps: HandlerDeps) => () =>
  deps.backups.list.pipe(
    Effect.mapError(backupError),
    Effect.map(backups => ({ backups: backups.map(backup => ({ ...backup })) })),
  )

export const backupsHandlers = (deps: HandlerDeps) => ({
  'backup.get': getBackup(deps),
  'backup.save': saveBackup(deps),
  'backup.clear': clearBackup(deps),
  'backup.test': testBackup(deps),
  'backup.run': runBackup(deps),
  'backup.list': listBackups(deps),
})
