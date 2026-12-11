import { BunServices } from '@effect/platform-bun'
import { Clock, Effect, Fiber, FileSystem, Path, PlatformError, Schema, Stream } from 'effect'
import { ChildProcess } from 'effect/process'

import { PluginSecrets } from '../secrets/PluginSecrets.ts'
import { pluginError, PluginError } from './errors.ts'
import {
  copyPluginSource,
  extractVersion,
  readBytes,
  removePath,
  sha256Blobs,
  temporaryDirectory,
} from './files.ts'
import { PluginManifest, requiredSecretNames } from './manifest.ts'
import { PLUGIN_BUNDLE_ENTRY, pluginNameValid, pluginVersionDir } from './paths.ts'
import { PluginStore } from './PluginStore.ts'

const encodeManifestText = Schema.encodeUnknownEffect(Schema.fromJsonString(PluginManifest))
const decodeManifest = Schema.decodeUnknownEffect(Schema.fromJsonString(PluginManifest))

export interface InstallInput {
  readonly dataDir: string
  readonly folder: string
  readonly enableFor?: string
}

export interface InstalledPlugin {
  readonly name: string
  readonly version: number
  readonly hash: string
  readonly manifest: PluginManifest
}

interface CommandOutput {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
}

const outputText = (command: string, output: CommandOutput) =>
  [`\`${command}\` exited with ${output.code}`, output.stdout.trim(), output.stderr.trim()]
    .filter(part => part !== '')
    .join('\n')

const collectText = (stream: Stream.Stream<Uint8Array, PlatformError.PlatformError>) =>
  stream.pipe(Stream.decodeText(), Stream.mkString, Effect.orDie, Effect.forkChild)

const runCommand = Effect.fn('Plugins.runCommand')(
  function* (command: ReadonlyArray<string>, cwd: string) {
    const executable = command[0]
    if (executable === undefined) {
      return yield* new PluginError({
        operation: 'Plugins.runCommand',
        message: 'empty command',
      })
    }
    const handle = yield* ChildProcess.make(executable, command.slice(1), {
      cwd,
      env: { BUN_BE_BUN: '1' },
      extendEnv: true,
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const stdoutFiber = yield* collectText(handle.stdout)
    const stderrFiber = yield* collectText(handle.stderr)
    const status = yield* handle.exitStatus
    const stdout = yield* Fiber.join(stdoutFiber)
    const stderr = yield* Fiber.join(stderrFiber)
    return {
      code: status._tag === 'Exited' ? status.code : 1,
      stdout,
      stderr,
    }
  },
  Effect.scoped,
  Effect.provide(BunServices.layer),
  Effect.mapError(pluginError('Plugins.runCommand')),
)

const commandOrError = Effect.fn('Plugins.install.command')(function* (
  command: ReadonlyArray<string>,
  cwd: string,
) {
  const output = yield* runCommand(command, cwd)
  if (output.code !== 0) {
    return yield* new PluginError({
      operation: 'Plugins.install.command',
      message: outputText(command.join(' '), output),
    })
  }
  return output
})

export const readPluginManifest = Effect.fn('Plugins.install.readManifest')(function* (
  folder: string,
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const text = yield* fs
    .readFileString(path.join(folder, 'plugin.json'))
    .pipe(Effect.mapError(pluginError('Plugins.install.readManifest')))
  const manifest = yield* decodeManifest(text).pipe(
    Effect.mapError(
      error => new PluginError({ operation: 'Plugins.install.manifest', message: error.message }),
    ),
  )
  if (!pluginNameValid(manifest.name)) {
    return yield* new PluginError({
      operation: 'Plugins.install.manifest',
      message: `invalid plugin name '${manifest.name}'; use 1-64 lowercase letters, digits, '.', '_' or '-', starting with a letter or digit`,
    })
  }
  if (manifest.description.trim() === '') {
    return yield* new PluginError({
      operation: 'Plugins.install.manifest',
      message: 'plugin description must not be empty',
    })
  }
  return manifest
}, Effect.provide(BunServices.layer))

const packSource = (folder: string, target: string) =>
  commandOrError(
    ['tar', '--exclude=node_modules', '--exclude=.git', '-czf', target, '-C', folder, '.'],
    folder,
  )

const checkBuild = (operation: string, result: Bun.BuildOutput) => {
  if (!result.success) {
    const logs = result.logs.map(log => log.message).join('\n')
    return Effect.fail(
      new PluginError({
        operation,
        message: logs === '' ? 'Bun.build failed' : logs,
      }),
    )
  }
  const output = result.outputs[0]
  if (output === undefined) {
    return Effect.fail(new PluginError({ operation, message: 'Bun.build produced no output' }))
  }
  return Effect.succeed(output.path)
}

const bundlePlugin = Effect.fn('Plugins.install.bundle')(function* (
  folder: string,
  outdir: string,
) {
  const path = yield* Path.Path
  const result = yield* Effect.tryPromise({
    try: () =>
      Bun.build({
        entrypoints: [path.join(folder, PLUGIN_BUNDLE_ENTRY)],
        outdir,
        target: 'bun',
        format: 'esm',
        packages: 'bundle',
        sourcemap: 'none',
        minify: false,
      }),
    catch: pluginError('Plugins.install.bundle'),
  })
  return yield* checkBuild('Plugins.install.bundle', result)
}, Effect.provide(BunServices.layer))

const bundleUi = Effect.fn('Plugins.install.bundleUi')(function* (folder: string, outdir: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const entrypoint = path.join(folder, 'src', 'ui.ts')
  const entryExists = yield* fs
    .exists(entrypoint)
    .pipe(Effect.mapError(pluginError('Plugins.install.bundleUi')))
  if (!entryExists) return null
  const result = yield* Effect.tryPromise({
    try: () =>
      Bun.build({
        entrypoints: [entrypoint],
        outdir,
        target: 'browser',
        format: 'esm',
        packages: 'bundle',
        sourcemap: 'none',
        minify: true,
      }),
    catch: pluginError('Plugins.install.bundleUi'),
  })
  return yield* checkBuild('Plugins.install.bundleUi', result)
}, Effect.provide(BunServices.layer))

export const installPlugin = Effect.fn('Plugins.install')(function* (input: InstallInput) {
  const store = yield* PluginStore
  const path = yield* Path.Path
  const folder = path.resolve(input.folder)
  const manifest = yield* readPluginManifest(folder)

  if (input.enableFor !== undefined) {
    const secrets = yield* PluginSecrets
    yield* store.ensureAgent(manifest.name, input.enableFor)
    const present = yield* secrets.listNames(manifest.name, input.enableFor)
    const missing = requiredSecretNames(manifest).filter(name => !present.includes(name))
    if (missing.length > 0) {
      return yield* new PluginError({
        operation: 'Plugins.install.secrets',
        message: `missing required plugin secrets for agent '${input.enableFor}': ${missing.join(', ')}`,
      })
    }
  }

  const temporary = yield* temporaryDirectory('blob-plugin-install-')
  const cleanup = removePath(temporary).pipe(Effect.ignore)
  return yield* Effect.gen(function* () {
    const workdir = path.join(temporary, 'plugin')
    yield* copyPluginSource(folder, workdir)
    yield* commandOrError([process.execPath, 'install', '--no-save'], workdir)
    yield* commandOrError(
      [
        process.execPath,
        path.join(workdir, 'node_modules', '.bin', 'effect-tsgo'),
        'tsrs',
        '--noEmit',
      ],
      workdir,
    )
    const sourcePath = path.join(temporary, 'source.tar.gz')
    const bundleDir = path.join(temporary, 'bundle')
    const uiDir = path.join(temporary, 'ui')
    yield* packSource(workdir, sourcePath)
    const bundleOutput = yield* bundlePlugin(workdir, bundleDir)
    const uiOutput = yield* bundleUi(workdir, uiDir)
    const source = yield* readBytes(sourcePath)
    const bundle = yield* readBytes(bundleOutput)
    const ui = uiOutput === null ? null : yield* readBytes(uiOutput)
    const encodedManifest = yield* encodeManifestText(manifest).pipe(
      Effect.mapError(
        error =>
          new PluginError({ operation: 'Plugins.install.manifestJson', message: error.message }),
      ),
    )
    const manifestText = `${encodedManifest}\n`
    const hash = yield* sha256Blobs(
      ui === null ? [manifestText, source, bundle] : [manifestText, source, bundle, ui],
    )
    const createdAt = Math.floor((yield* Clock.currentTimeMillis) / 1000)
    const version = yield* store.insertVersion(
      { plugin: manifest.name, hash, manifest: manifestText, source, bundle, ui, createdAt },
      input.enableFor,
    )
    yield* extractVersion(
      pluginVersionDir(path, input.dataDir, manifest.name, hash),
      manifestText,
      source,
      bundle,
      ui,
    )
    return { name: manifest.name, version, hash, manifest }
  }).pipe(Effect.ensuring(cleanup))
}, Effect.provide(BunServices.layer))
