import { Effect, FileSystem, Path } from 'effect'
import { ExtensionStore } from '@blob-1/storage/extensions'
import { Settings, now } from '@blob-1/shared'
import { copyAssetFiles, readCatalog, type BuiltinCatalogEntry } from './catalog.ts'

const replaceDirectory = Effect.fn('Builtins.replaceDirectory')(function* (
  sourceRoot: string,
  targetDir: string,
  files: readonly string[],
  hashFile?: { readonly name: string; readonly value: string },
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const parent = path.dirname(targetDir)
  yield* fs.makeDirectory(parent, { recursive: true })
  const staging = yield* fs.makeTempDirectoryScoped({ directory: parent })
  yield* copyAssetFiles(sourceRoot, staging, files)
  if (hashFile) yield* fs.writeFileString(path.join(staging, hashFile.name), hashFile.value)
  yield* fs.remove(targetDir, { recursive: true, force: true })
  yield* fs.rename(staging, targetDir)
}, Effect.scoped)

const syncSdk = Effect.fn('Builtins.syncSdk')(function* (
  builtinsDir: string,
  sdkHash: string,
  sdkFiles: readonly string[],
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const target = path.join((yield* Settings).dataDir, 'extensions', '.sdk')
  const marker = path.join(target, '.hash')
  if ((yield* fs.exists(marker)) && (yield* fs.readFileString(marker)).trim() === sdkHash) return
  yield* replaceDirectory(path.join(builtinsDir, 'sdk'), target, sdkFiles, {
    name: '.hash',
    value: sdkHash,
  })
})

const syncBuiltin = Effect.fn('Builtins.syncOne')(function* (
  builtinsDir: string,
  entry: BuiltinCatalogEntry,
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const db = yield* ExtensionStore
  const target = path.join((yield* Settings).dataDir, 'extensions', entry.id)
  const source = path.join(builtinsDir, 'extensions', entry.id, 'bundle')
  const [existing] = yield* db.byId(entry.id)
  if (!existing) {
    yield* replaceDirectory(source, target, entry.bundleFiles, { name: '.hash', value: entry.hash })
    yield* db.insertBuiltin({
      id: entry.id,
      name: entry.name,
      kind: entry.kind,
      hash: entry.hash,
      now: yield* now,
    })
    return
  }
  if (existing.origin !== 'builtin') return
  const marker = path.join(target, '.hash')
  const manifestExists =
    (yield* fs.exists(path.join(target, 'manifest.json'))) &&
    (yield* fs.exists(marker)) &&
    (yield* fs.readFileString(marker)) === entry.hash
  if (existing.builtin_hash === entry.hash && manifestExists) return
  yield* replaceDirectory(source, target, entry.bundleFiles, { name: '.hash', value: entry.hash })
  yield* db.updateBuiltin({
    id: entry.id,
    name: entry.name,
    kind: entry.kind,
    hash: entry.hash,
  })
})

export const seedBuiltins = Effect.fn('Builtins.seed')(function* (builtinsDir: string) {
  const catalog = yield* readCatalog(builtinsDir)
  if (!catalog) return
  yield* syncSdk(builtinsDir, catalog.sdkHash, catalog.sdkFiles)
  for (const entry of catalog.extensions) yield* syncBuiltin(builtinsDir, entry)
})
