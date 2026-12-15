import { ExtensionKind } from '../protocol/index.ts'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { safePath } from '@blob-1/shared/archive'
import { problem } from '@blob-1/shared'

export const BuiltinCatalogEntry = Schema.Struct({
  id: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  kind: ExtensionKind,
  version: Schema.NonEmptyString,
  hash: Schema.NonEmptyString,
  bundleFiles: Schema.Array(Schema.NonEmptyString),
  sourceFiles: Schema.Array(Schema.NonEmptyString),
})
export type BuiltinCatalogEntry = typeof BuiltinCatalogEntry.Type

export const BuiltinsCatalog = Schema.Struct({
  sdkHash: Schema.NonEmptyString,
  sdkFiles: Schema.Array(Schema.NonEmptyString),
  extensions: Schema.Array(BuiltinCatalogEntry),
})
export type BuiltinsCatalog = typeof BuiltinsCatalog.Type

const decodeCatalog = Schema.decodeUnknownEffect(Schema.fromJsonString(BuiltinsCatalog))

export const readCatalog = Effect.fn('Builtins.readCatalog')(function* (builtinsDir: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const file = path.join(builtinsDir, 'catalog.json')
  if (!(yield* fs.exists(file))) return undefined
  return yield* decodeCatalog(yield* fs.readFileString(file))
})

export const copyAssetFiles = Effect.fn('Builtins.copyAssetFiles')(function* (
  sourceRoot: string,
  targetDir: string,
  files: readonly string[],
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  yield* fs.makeDirectory(targetDir, { recursive: true })
  for (const relative of files) {
    if (!safePath(relative)) return yield* problem('Invalid built-in asset path: ' + relative)
    const destination = path.join(targetDir, relative)
    yield* fs.makeDirectory(path.dirname(destination), { recursive: true })
    yield* fs.writeFile(destination, yield* fs.readFile(path.join(sourceRoot, relative)))
  }
})
