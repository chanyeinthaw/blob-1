import { BunServices } from '@effect/platform-bun'
import {
  DateTime,
  Effect,
  FileSystem,
  Option,
  Path,
  PlatformError,
  Predicate,
  Schema,
} from 'effect'
import { Digest } from 'effect/crypto'

import { pluginError, PluginError } from './errors.ts'
import { PluginManifest } from './manifest.ts'
import { pluginLogPath, PLUGIN_TEMPLATE_DIR } from './paths.ts'

const LOG_CAP_BYTES = 256 * 1024
const TemplateManifestJson = Schema.fromJsonString(PluginManifest)
const decodeTemplateManifest = Schema.decodeUnknownEffect(TemplateManifestJson)
const encodeTemplateManifest = Schema.encodeUnknownEffect(TemplateManifestJson)
const isPluginError = Schema.is(PluginError)

const platform = <A, E>(
  operation: string,
  effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>,
) =>
  effect.pipe(
    Effect.provide(BunServices.layer),
    Effect.mapError(cause => (isPluginError(cause) ? cause : pluginError(operation)(cause))),
  )

export const sha256Blobs = Effect.fn('Plugins.sha256Blobs')(function* (
  parts: ReadonlyArray<Uint8Array | string>,
) {
  const digest = yield* Digest.Digest
  const encoder = new TextEncoder()
  const size = parts.reduce(
    (total, part) => total + (Predicate.isString(part) ? encoder.encode(part).length : part.length),
    0,
  )
  const joined = new Uint8Array(size)
  let offset = 0
  for (const part of parts) {
    const bytes = Predicate.isString(part) ? encoder.encode(part) : part
    joined.set(bytes, offset)
    offset += bytes.length
  }
  return yield* digest.digestHex(Digest.sha256, joined)
}, Effect.provide(Digest.layerWebCrypto))

export const pathExists = Effect.fn('Plugins.pathExists')(
  function* (path: string) {
    const fs = yield* FileSystem.FileSystem
    return yield* fs.exists(path)
  },
  Effect.provide(BunServices.layer),
  Effect.orElseSucceed(() => false),
)

export const extractVersion = Effect.fn('Plugins.extractVersion')(
  function* (
    directory: string,
    manifest: string,
    source: Uint8Array,
    bundle: Uint8Array,
    ui?: Uint8Array | null,
  ) {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.makeDirectory(directory, { recursive: true })
    yield* fs.writeFile(path.join(directory, 'bundle.js'), bundle)
    yield* fs.writeFile(path.join(directory, 'source.tar.gz'), source)
    yield* fs.writeFileString(path.join(directory, 'plugin.json'), manifest)
    if (ui !== undefined && ui !== null) yield* fs.writeFile(path.join(directory, 'ui.js'), ui)
  },
  effect => platform('Plugins.extractVersion', effect),
)

export const ensurePluginDataDir = Effect.fn('Plugins.ensurePluginDataDir')(
  function* (directory: string) {
    const fs = yield* FileSystem.FileSystem
    yield* fs.makeDirectory(directory, { recursive: true })
  },
  effect => platform('Plugins.ensurePluginDataDir', effect),
)

export const appendPluginLog = Effect.fn('Plugins.appendPluginLog')(
  function* (dataDir: string, plugin: string, agentId: string, level: string, text: string) {
    const fs = yield* FileSystem.FileSystem
    const pathService = yield* Path.Path
    const now = yield* DateTime.now
    const path = pluginLogPath(pathService, dataDir, plugin, agentId)
    yield* fs.makeDirectory(pathService.dirname(path), { recursive: true })
    const line = `[${DateTime.formatIso(now)}] ${level} ${text.replace(/\r?\n/gu, '\\n')}\n`
    let size = 0
    if (yield* fs.exists(path)) {
      size = Number((yield* fs.stat(path)).size)
    }
    if (size + line.length > LOG_CAP_BYTES) {
      yield* fs.rename(path, `${path}.1`).pipe(Effect.ignore)
    }
    yield* fs.writeFileString(path, line, { flag: 'a' })
  },
  effect => platform('Plugins.appendPluginLog', effect),
)

const dateTimeMillis = (text: string) => {
  const parsed = DateTime.make(text)
  return Option.isNone(parsed) ? Number.NaN : DateTime.toEpochMillis(parsed.value)
}

const logTime = (line: string) => {
  const match = /^\[([^\]]+)\]/u.exec(line)
  return match?.[1] === undefined ? 0 : dateTimeMillis(match[1])
}

export const readPluginLog = Effect.fn('Plugins.readPluginLog')(
  function* (
    dataDir: string,
    plugin: string,
    agentId: string,
    lines: number | undefined,
    since: string | undefined,
  ) {
    const fs = yield* FileSystem.FileSystem
    const pathService = yield* Path.Path
    const path = pluginLogPath(pathService, dataDir, plugin, agentId)
    if (!(yield* fs.exists(path))) return ''
    const text = yield* fs.readFileString(path).pipe(Effect.orElseSucceed(() => ''))
    const all = text.split('\n').filter(line => line !== '')
    let selected = all
    if (since !== undefined) {
      const numeric = /^[0-9]+$/u.test(since) ? Number(since) * 1000 : dateTimeMillis(since)
      selected = all.filter(line => logTime(line) >= numeric)
    }
    if (lines !== undefined) selected = selected.slice(-Math.max(1, lines))
    return selected.join('\n')
  },
  effect => platform('Plugins.readPluginLog', effect),
)

export const tailPluginLog = (dataDir: string, plugin: string, agentId: string, count = 20) =>
  readPluginLog(dataDir, plugin, agentId, count, undefined).pipe(Effect.orElseSucceed(() => ''))

const copyRecursive = Effect.fn('Plugins.copyRecursive')(function* (
  source: string,
  target: string,
  excludeDist: boolean,
  // oxlint-disable-next-line anti-slop/no-return-type-annotations -- recursion requires an explicit effect boundary
): Effect.fn.Return<void, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  yield* fs.makeDirectory(target, { recursive: true })
  const entries = yield* fs.readDirectoryEntries(source)
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue
    if (excludeDist && entry.name === 'dist') continue
    const from = path.join(source, entry.name)
    const to = path.join(target, entry.name)
    if (entry.type === 'Directory') yield* copyRecursive(from, to, excludeDist)
    else if (entry.type === 'File') yield* fs.writeFile(to, yield* fs.readFile(from))
  }
})

const makeTsconfigPortable = Effect.fn('Plugins.makeTsconfigPortable')(
  function* (target: string) {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const tsconfigPath = path.join(target, 'tsconfig.json')
    if (!(yield* fs.exists(tsconfigPath))) return
    const text = yield* fs.readFileString(tsconfigPath)
    if (!text.includes('../../tsconfig.effect.json')) return
    const repoRoot = path.resolve(PLUGIN_TEMPLATE_DIR, '../..')
    yield* fs.writeFile(
      path.join(target, 'tsconfig.effect.json'),
      yield* fs.readFile(path.join(repoRoot, 'tsconfig.effect.json')),
    )
    yield* fs.writeFile(
      path.join(target, 'tsconfig.base.json'),
      yield* fs.readFile(path.join(repoRoot, 'tsconfig.base.json')),
    )
    yield* fs.writeFileString(
      tsconfigPath,
      text.replace('../../tsconfig.effect.json', './tsconfig.effect.json'),
    )
  },
  effect => platform('Plugins.makeTsconfigPortable', effect),
)

export const copyPluginSource = Effect.fn('Plugins.copyPluginSource')(
  function* (source: string, target: string) {
    yield* copyRecursive(source, target, true)
    yield* makeTsconfigPortable(target)
  },
  effect => platform('Plugins.copyPluginSource', effect),
)

export const copyTemplate = Effect.fn('Plugins.copyTemplate')(
  function* (workspace: string, name: string) {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const target = path.join(workspace, 'plugins', name)
    yield* copyRecursive(PLUGIN_TEMPLATE_DIR, target, false)
    yield* makeTsconfigPortable(target)
    const manifestPath = path.join(target, 'plugin.json')
    const manifest = yield* decodeTemplateManifest(yield* fs.readFileString(manifestPath)).pipe(
      Effect.mapError(
        error => new PluginError({ operation: 'Plugins.copyTemplate', message: error.message }),
      ),
    )
    const encoded = yield* encodeTemplateManifest({ ...manifest, name }).pipe(
      Effect.mapError(
        error => new PluginError({ operation: 'Plugins.copyTemplate', message: error.message }),
      ),
    )
    yield* fs.writeFileString(manifestPath, `${encoded}\n`)
    return target
  },
  effect => platform('Plugins.copyTemplate', effect),
)

export const removePluginFiles = Effect.fn('Plugins.removePluginFiles')(
  function* (dataDir: string, plugin: string) {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.remove(path.join(dataDir, 'plugins', plugin), { recursive: true, force: true })
  },
  effect => platform('Plugins.removePluginFiles', effect),
)

export const removePath = Effect.fn('Plugins.removePath')(
  function* (target: string) {
    const fs = yield* FileSystem.FileSystem
    yield* fs.remove(target, { recursive: true, force: true })
  },
  effect => platform('Plugins.removePath', effect),
)

export const writeBytes = Effect.fn('Plugins.writeBytes')(
  function* (path: string, bytes: Uint8Array) {
    const fs = yield* FileSystem.FileSystem
    yield* fs.writeFile(path, bytes)
  },
  effect => platform('Plugins.writeBytes', effect),
)

export const readBytes = Effect.fn('Plugins.readBytes')(
  function* (path: string) {
    const fs = yield* FileSystem.FileSystem
    return yield* fs.readFile(path)
  },
  effect => platform('Plugins.readBytes', effect),
)

export const temporaryDirectory = Effect.fn('Plugins.temporaryDirectory')(
  function* (prefix: string) {
    const fs = yield* FileSystem.FileSystem
    return yield* fs.makeTempDirectory({ prefix })
  },
  effect => platform('Plugins.temporaryDirectory', effect),
)
