import { Effect, FileSystem, Path } from 'effect'
import { builtinsDir, coreFiles, dashboardDir } from './assetPaths.ts'

const location = Effect.fn('assets.location')(function* (file: string) {
  const path = yield* Path.Path
  return Bun.isStandaloneExecutable
    ? path.join(import.meta.dir, file.startsWith('skills/') ? file : path.basename(file))
    : path.resolve(import.meta.dir, '..', file)
})

export const builtinsPath = location(builtinsDir)

export const coreFile = Effect.fn('assets.coreFile')(function* (key: keyof typeof coreFiles) {
  const fs = yield* FileSystem.FileSystem
  return yield* fs.readFile(yield* location(coreFiles[key]))
})

export const dashboardFile = Effect.fn('assets.dashboardFile')(function* (name: string) {
  const path = yield* Path.Path
  const fs = yield* FileSystem.FileSystem
  const root = yield* location(dashboardDir)
  const file = path.resolve(root, name)
  if (!file.startsWith(root + path.sep) || !(yield* fs.exists(file))) return
  return yield* fs.readFile(file)
})
