import { BunRuntime, BunServices } from '@effect/platform-bun'
import { Effect, FileSystem, Path, Predicate, Schema } from 'effect'
import { Hex } from 'effect/encoding'
import { ChildProcess } from 'effect/process'
import { ExtensionManifest } from '../src/protocol/index.ts'

const root = Path.Path.pipe(Effect.map(p => p.resolve(import.meta.dir, '../../..')))

const decodeManifest = Schema.decodeUnknownEffect(Schema.fromJsonString(ExtensionManifest))
const decodeJsonObject = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.JsonObject))
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Json))
const decodeWorkspace = Schema.decodeUnknownEffect(
  Schema.Struct({
    catalog: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  }),
)

const fail = (message: string) => Effect.fail(new Error(message))

const runCommand = Effect.fn('Package.run')(function* (
  cmd: string,
  args: readonly string[],
  cwd: string,
) {
  const proc = yield* ChildProcess.make(cmd, [...args], {
    cwd,
    stdout: 'inherit',
    stderr: 'inherit',
  })
  const code = yield* proc.exitCode
  if (code !== 0) return yield* fail(cmd + ' ' + args.join(' ') + ' exited with ' + code)
}, Effect.scoped)

const listFiles = Effect.fn('Package.listFiles')(function* (
  dir: string,
  skip: ReadonlySet<string> = new Set(),
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  if (!(yield* fs.exists(dir))) return []
  const files: string[] = []
  const walk = (
    relative: string,
  ): Effect.Effect<void, unknown, FileSystem.FileSystem | Path.Path> =>
    Effect.gen(function* () {
      const current = relative ? path.join(dir, relative) : dir
      for (const name of (yield* fs.readDirectory(current)).toSorted()) {
        if (skip.has(name)) continue
        const next = relative ? relative + '/' + name : name
        const info = yield* fs.lstat(path.join(dir, next))
        if (info.type === 'Directory') yield* walk(next)
        else if (info.type === 'File') files.push(next)
      }
    })
  yield* walk('')
  return files
})

const hashDirectory = Effect.fn('Package.hashDirectory')(function* (
  dir: string,
  files: readonly string[],
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const hasher = new Bun.CryptoHasher('sha256')
  for (const relative of files) {
    hasher.update(relative + '\0')
    hasher.update(yield* fs.readFile(path.join(dir, relative)))
    hasher.update('\0')
  }
  return Hex.encode(hasher.digest())
})

const readCatalogMap = Effect.fn('Package.readCatalogMap')(function* (repoRoot: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const raw = Bun.YAML.parse(yield* fs.readFileString(path.join(repoRoot, 'pnpm-workspace.yaml')))
  const parsed = yield* decodeWorkspace(raw)
  return parsed.catalog ?? {}
})

const rewriteDependencyMap = Effect.fn('Package.rewriteDeps')(function* (
  deps: Schema.Json | undefined,
  catalog: Readonly<Record<string, string>>,
  extensionId: string,
) {
  if (!Predicate.isObject(deps) || Array.isArray(deps)) return deps
  const result: Record<string, string> = {}
  for (const [pkg, raw] of Object.entries(deps)) {
    if (!Predicate.isString(raw)) continue
    if (raw === 'catalog:') {
      const version = catalog[pkg]
      if (!version) return yield* fail('Missing catalog version for ' + pkg + ' in ' + extensionId)
      result[pkg] = version
      continue
    }
    if (raw.startsWith('workspace:')) {
      if (pkg === '@blob-1/extensions') {
        result[pkg] = 'file:../../.sdk/extensions.tgz'
        continue
      }
      return yield* fail(
        'Built-in extension ' + extensionId + ' cannot depend on workspace package ' + pkg,
      )
    }
    result[pkg] = raw
  }
  return result
})

const buildSdk = Effect.fn('Package.buildSdk')(function* (
  repoRoot: string,
  outDir: string,
  catalog: Readonly<Record<string, string>>,
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const sdkStage = path.join(outDir, '.sdk-stage')
  const sdkOut = path.join(outDir, 'sdk')
  yield* fs.makeDirectory(sdkStage, { recursive: true })
  yield* fs.makeDirectory(sdkOut, { recursive: true })
  const extDir = path.join(repoRoot, 'packages/extensions')
  yield* runCommand(
    'bun',
    [
      'build',
      'src/sdk/index.ts',
      '--outfile',
      path.join(sdkStage, 'sdk.mjs'),
      '--target=bun',
      '--external=effect',
      '--external=effect/*',
      '--external=node:*',
    ],
    extDir,
  )
  yield* runCommand(
    'bun',
    [
      'build',
      'src/protocol/index.ts',
      '--outfile',
      path.join(sdkStage, 'protocol.mjs'),
      '--target=bun',
      '--external=effect',
      '--external=effect/*',
      '--external=node:*',
    ],
    extDir,
  )
  yield* runCommand(
    path.join(repoRoot, 'node_modules/.bin/tsc'),
    ['--project', path.join(extDir, 'tsconfig.sdk.json'), '--outDir', path.join(sdkStage, 'types')],
    repoRoot,
  )
  const typesDir = path.join(sdkStage, 'types')
  for (const rel of yield* listFiles(typesDir)) {
    if (!rel.endsWith('.d.ts')) continue
    const file = path.join(typesDir, rel)
    const content = yield* fs.readFileString(file)
    if (!content.includes("'@blob-1/contracts'") && !content.includes('"@blob-1/contracts"'))
      continue
    const depth = rel.split('/').length - 1
    const prefix = depth === 0 ? './' : '../'.repeat(depth)
    const target = prefix + 'contracts/src/protocol.js'
    const updated = content
      .replaceAll("'@blob-1/contracts'", "'" + target + "'")
      .replaceAll('"@blob-1/contracts"', '"' + target + '"')
    yield* fs.writeFileString(file, updated)
  }
  const effectVersion = catalog.effect
  if (!effectVersion) return yield* fail('Missing effect version in pnpm-workspace.yaml catalog')
  const pkg = {
    name: '@blob-1/extensions',
    version: '1.0.0',
    type: 'module',
    exports: {
      './sdk': {
        types: './types/extensions/src/sdk/index.d.ts',
        default: './sdk.mjs',
      },
      './protocol': {
        types: './types/extensions/src/protocol/index.d.ts',
        default: './protocol.mjs',
      },
    },
    peerDependencies: { effect: effectVersion },
  }
  yield* fs.writeFileString(path.join(sdkStage, 'package.json'), (yield* encodeJson(pkg)) + '\n')
  const stageFiles = yield* listFiles(sdkStage)
  const sdkHash = yield* hashDirectory(sdkStage, stageFiles)
  yield* runCommand(
    'bun',
    ['pm', 'pack', '--filename', path.join(sdkOut, 'extensions.tgz'), '--quiet'],
    sdkStage,
  )
  yield* fs.remove(sdkStage, { recursive: true })
  const sdkFiles = yield* listFiles(sdkOut)
  return { sdkHash, sdkFiles }
})

const copySourceFiles = Effect.fn('Package.copySource')(function* (
  srcDir: string,
  sourceDir: string,
  catalog: Readonly<Record<string, string>>,
  id: string,
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const sourceSkip = new Set(['node_modules', 'dist', '.git'])
  for (const rel of yield* listFiles(srcDir, sourceSkip)) {
    const target = path.join(sourceDir, rel)
    yield* fs.makeDirectory(path.dirname(target), { recursive: true })
    if (rel !== 'package.json') {
      yield* fs.copyFile(path.join(srcDir, rel), target)
      continue
    }
    const parsed = yield* decodeJsonObject(yield* fs.readFileString(path.join(srcDir, rel)))
    const deps = yield* rewriteDependencyMap(parsed.dependencies, catalog, id)
    const devDeps = yield* rewriteDependencyMap(parsed.devDependencies, catalog, id)
    const entries = Object.entries(parsed).map(([k, v]) =>
      k === 'dependencies' && deps !== undefined
        ? [k, deps]
        : k === 'devDependencies' && devDeps !== undefined
          ? [k, devDeps]
          : [k, v],
    )
    yield* fs.writeFileString(target, (yield* encodeJson(Object.fromEntries(entries))) + '\n')
  }
})

const packageExtension = Effect.fn('Package.extension')(function* (
  extRoot: string,
  outDir: string,
  id: string,
  catalog: Readonly<Record<string, string>>,
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const srcDir = path.join(extRoot, id)
  const manifestPath = path.join(srcDir, 'manifest.json')
  const meta = yield* decodeManifest(yield* fs.readFileString(manifestPath))
  if (meta.id !== id) return yield* fail('Manifest ID mismatch in extensions/' + id)
  const entryTs = path.join(srcDir, 'src/index.ts')
  const hasBackend = yield* fs.exists(entryTs)
  const kind = meta.kind ?? (hasBackend ? 'thread' : 'ui')
  const dest = path.join(outDir, 'extensions', id)
  const bundleDir = path.join(dest, 'bundle')
  const sourceDir = path.join(dest, 'source')
  yield* fs.makeDirectory(bundleDir, { recursive: true })
  yield* fs.makeDirectory(sourceDir, { recursive: true })
  yield* fs.copyFile(manifestPath, path.join(bundleDir, 'manifest.json'))
  if (kind === 'thread') {
    if (!hasBackend) return yield* fail('Thread extension missing src/index.ts: ' + id)
    yield* runCommand(
      'bun',
      ['build', 'src/index.ts', '--outfile', path.join(bundleDir, 'extension.mjs'), '--target=bun'],
      srcDir,
    )
  }
  const uiSrc = path.join(srcDir, 'ui')
  if (yield* fs.exists(uiSrc)) {
    for (const rel of yield* listFiles(uiSrc, new Set(['node_modules', '.git']))) {
      const target = path.join(bundleDir, 'ui', rel)
      yield* fs.makeDirectory(path.dirname(target), { recursive: true })
      yield* fs.copyFile(path.join(uiSrc, rel), target)
    }
  }
  yield* copySourceFiles(srcDir, sourceDir, catalog, id)
  const bundleFiles = yield* listFiles(bundleDir)
  const sourceFiles = yield* listFiles(sourceDir)
  const allFiles = yield* listFiles(dest)
  const hash = yield* hashDirectory(dest, allFiles)
  return {
    id,
    name: meta.name ?? id,
    kind,
    version: meta.version,
    hash,
    bundleFiles,
    sourceFiles,
  }
})

const main = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const repoRoot = yield* root
  const outDir = path.join(repoRoot, 'apps/server/builtins')
  yield* fs.remove(outDir, { recursive: true, force: true })
  yield* fs.makeDirectory(outDir, { recursive: true })
  const catalog = yield* readCatalogMap(repoRoot)
  const { sdkHash, sdkFiles } = yield* buildSdk(repoRoot, outDir, catalog)
  const extensionsRoot = path.join(repoRoot, 'extensions')
  const entries = []
  if (yield* fs.exists(extensionsRoot)) {
    for (const id of (yield* fs.readDirectory(extensionsRoot)).toSorted()) {
      if (id.startsWith('.')) continue
      const manifest = path.join(extensionsRoot, id, 'manifest.json')
      if (!(yield* fs.exists(manifest))) continue
      entries.push(yield* packageExtension(extensionsRoot, outDir, id, catalog))
    }
  }
  const manifest = { sdkHash, sdkFiles, extensions: entries }
  yield* fs.writeFileString(path.join(outDir, 'catalog.json'), (yield* encodeJson(manifest)) + '\n')
})

main.pipe(Effect.provide(BunServices.layer), BunRuntime.runMain)
