import { BunServices } from '@effect/platform-bun'
import { Config, Effect, FileSystem, Option, Path } from 'effect'

import { installPlugin, readPluginManifest } from './Installer.ts'
import { copyPluginSource, removePath } from './files.ts'
import { pluginBuiltinsDir, pluginsRoot } from './paths.ts'
import { PluginStore } from './PluginStore.ts'

export interface SeedBuiltinPluginsOptions {
  readonly dataDir: string
  readonly builtinsDir?: string
}

interface BuiltinPluginFolder {
  readonly name: string
  readonly folder: string
}

const listBuiltinPluginFolders = Effect.fn('Plugins.seedBuiltins.readDir')(function* (
  root: string,
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const entries = yield* fs.readDirectoryEntries(root)
  return entries
    .filter(entry => entry.type === 'Directory')
    .map(entry => entry.name)
    .toSorted()
    .map(name => ({ name, folder: path.join(root, name) }) satisfies BuiltinPluginFolder)
})

const stagingDirectory = Effect.fn('Plugins.seedBuiltins.staging')(function* (
  dataDir: string,
  name: string,
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = path.join(pluginsRoot(path, dataDir), '.staging')
  yield* fs.makeDirectory(root, { recursive: true })
  return yield* fs.makeTempDirectory({ directory: root, prefix: `${name}-` })
})

const seedOne = Effect.fn('Plugins.seedBuiltins.seedOne')(
  function* (dataDir: string, candidate: BuiltinPluginFolder) {
    const store = yield* PluginStore
    const manifest = yield* readPluginManifest(candidate.folder)
    const existing = yield* store.plugin(manifest.name)
    if (existing !== undefined) {
      yield* Effect.logInfo(`built-in plugin ${manifest.name} already present; skipping`)
      return
    }
    const staging = yield* stagingDirectory(dataDir, manifest.name)
    const install = Effect.gen(function* () {
      yield* copyPluginSource(candidate.folder, staging)
      return yield* installPlugin({ dataDir, folder: staging })
    })
    const installed = yield* install.pipe(Effect.ensuring(removePath(staging).pipe(Effect.ignore)))
    yield* Effect.logInfo(
      `built-in plugin ${installed.name} v${installed.version} installed disabled`,
    )
  },
  (effect, _dataDir, candidate) =>
    effect.pipe(
      Effect.catch(error =>
        Effect.logError(`built-in plugin ${candidate.name} seeding failed: ${error.message}`),
      ),
    ),
)

export const seedBuiltinPlugins = Effect.fn('Plugins.seedBuiltins')(
  function* (options: SeedBuiltinPluginsOptions) {
    const path = yield* Path.Path
    const configured = (yield* Config.option(Config.String('BLOB_1_BUILTIN_PLUGINS_DIR'))).pipe(
      Option.getOrUndefined,
    )
    const folders = yield* listBuiltinPluginFolders(
      options.builtinsDir ?? pluginBuiltinsDir(path, configured),
    )
    for (const folder of folders) yield* seedOne(options.dataDir, folder)
  },
  Effect.catch(error => Effect.logWarning(`built-in plugin seeding failed: ${error.message}`)),
  Effect.provide(BunServices.layer),
)
