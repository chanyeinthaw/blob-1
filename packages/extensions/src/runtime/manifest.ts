import { ExtensionManifest } from '../protocol/index.ts'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { Settings, problem } from '@blob-1/shared'

const manifest = Schema.decodeUnknownEffect(Schema.fromJsonString(ExtensionManifest))
const directory = Effect.fn('MiniApps.directory')(function* (id: string) {
  if (!/^[a-z0-9-]{1,64}$/.test(id)) return yield* problem('Invalid extension ID')
  const path = yield* Path.Path
  return path.join((yield* Settings).dataDir, 'extensions', id)
})
export const readManifest = Effect.fn('MiniApps.manifest')(function* (id: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const dir = yield* directory(id)
  const file = path.join(dir, 'manifest.json')
  if (!(yield* fs.exists(file))) return { dir, ui: undefined, name: undefined }
  const meta = yield* manifest(yield* fs.readFileString(file))
  if (meta.id !== id) return yield* problem('Extension manifest ID does not match ' + id)
  return { dir, ui: meta.ui, name: meta.name, version: meta.version }
})
