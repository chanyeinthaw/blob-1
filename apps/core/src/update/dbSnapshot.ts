import { Effect, FileSystem } from 'effect'

import { backupDir, ioError, runtimeDir, type UpdateError } from './layout.ts'

const backupsParent = (dataDir: string) => `${runtimeDir(dataDir)}/db-backup`

const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1)

export const backupDatabase = Effect.fnUntraced(function* (
  dataDir: string,
  database: string,
  updateId: string,
): Effect.fn.Return<void, UpdateError, FileSystem.FileSystem> {
  const fs = yield* FileSystem.FileSystem
  const parent = backupsParent(dataDir)
  yield* ioError('db backup: create backup directory')(
    fs.makeDirectory(parent, { recursive: true }),
  )
  const backup = backupDir(dataDir, updateId)
  const staging = `${parent}/.staging-${updateId}-${process.pid}`
  yield* fs.remove(staging, { recursive: true, force: true }).pipe(Effect.ignore)
  yield* ioError('db backup: create staging directory')(
    fs.makeDirectory(staging, { recursive: true }),
  )
  const finish = Effect.fnUntraced(function* (): Effect.fn.Return<
    void,
    UpdateError,
    FileSystem.FileSystem
  > {
    const name = baseName(database)
    for (const suffix of ['', '-wal', '-shm']) {
      const source = `${database}${suffix}`
      const exists = yield* fs.exists(source).pipe(Effect.orElseSucceed(() => false))
      if (!exists) continue
      yield* ioError('db backup: copy database')(fs.copyFile(source, `${staging}/${name}${suffix}`))
    }
    yield* fs.remove(backup, { recursive: true, force: true }).pipe(Effect.ignore)
    yield* ioError('db backup: publish snapshot')(fs.rename(staging, backup))
  })
  return yield* finish().pipe(
    Effect.onError(() => fs.remove(staging, { recursive: true, force: true }).pipe(Effect.ignore)),
  )
})

export const restoreDatabase = Effect.fnUntraced(function* (
  dataDir: string,
  database: string,
  updateId: string,
): Effect.fn.Return<void, UpdateError, FileSystem.FileSystem> {
  const fs = yield* FileSystem.FileSystem
  const backup = backupDir(dataDir, updateId)
  const backupExists = yield* fs.exists(backup).pipe(Effect.orElseSucceed(() => false))
  if (!backupExists) return
  const name = baseName(database)
  for (const suffix of ['', '-wal', '-shm']) {
    const saved = `${backup}/${name}${suffix}`
    const target = `${database}${suffix}`
    const savedExists = yield* fs.exists(saved).pipe(Effect.orElseSucceed(() => false))
    if (savedExists) {
      yield* ioError('db restore: copy database back')(fs.copyFile(saved, target))
    } else {
      yield* ioError('db restore: remove trial files')(fs.remove(target, { force: true }))
    }
  }
})

export const removeBackup = Effect.fnUntraced(function* (
  dataDir: string,
  updateId: string,
): Effect.fn.Return<void, never, FileSystem.FileSystem> {
  const fs = yield* FileSystem.FileSystem
  yield* fs
    .remove(backupDir(dataDir, updateId), { recursive: true, force: true })
    .pipe(Effect.ignore)
})
