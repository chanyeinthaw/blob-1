import type { RequestPayload } from '@blob-1/contracts'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { ExtensionStore } from '@blob-1/storage/extensions'
import { Settings, changed, now, problem } from '@blob-1/shared'
import { json } from '@blob-1/shared/encoding'
import { copyAssetFiles, readCatalog } from './catalog.ts'

const decodeObject = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.JsonObject))

const rewriteJsonFile = Effect.fn('Builtins.rewriteJsonFile')(function* (
  file: string,
  updates: Schema.JsonObject,
) {
  const fs = yield* FileSystem.FileSystem
  if (!(yield* fs.exists(file))) return
  const parsed = yield* decodeObject(yield* fs.readFileString(file))
  yield* fs.writeFileString(file, (yield* json({ ...parsed, ...updates })) + '\n')
})

export const cloneExtension = Effect.fn('Builtins.clone')(function* (
  builtinsDir: string,
  p: RequestPayload<'extensions.clone'>,
) {
  if (!/^[a-z0-9-]{1,64}$/.test(p.target) || p.target === 'web')
    return yield* problem('Invalid target extension ID')
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const db = yield* ExtensionStore
  if ((yield* db.byId(p.target)).length)
    return yield* problem('Extension already registered: ' + p.target)
  const root = path.join((yield* Settings).dataDir, 'extensions')
  const targetDir = path.join(root, p.target)
  if (yield* fs.exists(targetDir))
    return yield* problem('Extension directory already exists: ' + p.target)
  const catalog = yield* readCatalog(builtinsDir)
  const entry = catalog?.extensions.find(e => e.id === p.id)
  if (!entry) return yield* problem('Unknown built-in extension: ' + p.id)
  const displayName = p.name?.trim() || entry.name + ' (' + p.target + ')'
  yield* fs.makeDirectory(root, { recursive: true })
  const staging = yield* fs.makeTempDirectoryScoped({ directory: root })
  const extensionAssets = path.join(builtinsDir, 'extensions', entry.id)
  yield* copyAssetFiles(path.join(extensionAssets, 'bundle'), staging, entry.bundleFiles)
  yield* copyAssetFiles(
    path.join(extensionAssets, 'source'),
    path.join(staging, 'source'),
    entry.sourceFiles,
  )
  yield* rewriteJsonFile(path.join(staging, 'manifest.json'), { id: p.target, name: displayName })
  yield* rewriteJsonFile(path.join(staging, 'source', 'manifest.json'), {
    id: p.target,
    name: displayName,
  })
  yield* rewriteJsonFile(path.join(staging, 'source', 'package.json'), { name: p.target })
  yield* fs.rename(staging, targetDir)
  yield* db.insert({
    id: p.target,
    name: displayName,
    kind: entry.kind,
    command: null,
    args: '[]',
    cwd: null,
    token: null,
    autoRestart: 1,
    http: 0,
    secrets: '[]',
    enabled: 0,
    now: yield* now,
  })
  yield* changed('extensions')
  return { id: p.target, path: targetDir }
}, Effect.scoped)
