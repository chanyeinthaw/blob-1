import { BunServices } from '@effect/platform-bun'
import { Clock, Effect, FileSystem, Path, PlatformError, Predicate, Result, Schema } from 'effect'

import {
  invalidSkill,
  parseFrontmatter,
  SKILL_FILE,
  skillError,
  validSkillName,
  type SkillBundle,
  type SkillEntry,
  type SkillError,
  type SkillFile,
} from './types.ts'

const missing = (cause: unknown) =>
  Predicate.isObject(cause) &&
  (('code' in cause && cause.code === 'ENOENT') ||
    ('reason' in cause &&
      Predicate.isObject(cause.reason) &&
      '_tag' in cause.reason &&
      cause.reason._tag === 'NotFound'))

const mapSkillError = (operation: string) => Effect.mapError(skillError(operation))

const pathExists = Effect.fn('Skills.pathExists')(function* (path: string) {
  const fs = yield* FileSystem.FileSystem
  const result = yield* fs.access(path).pipe(Effect.result)
  return Result.isSuccess(result)
})

const pathEntryExists = Effect.fn('Skills.pathEntryExists')(function* (path: string) {
  const fs = yield* FileSystem.FileSystem
  const result = yield* fs.lstat(path).pipe(Effect.result)
  return Result.isSuccess(result)
})

export const prepareDirectory = Effect.fn('Skills.prepareDirectory')(function* (
  operation: string,
  path: string,
) {
  const fs = yield* FileSystem.FileSystem
  yield* fs.makeDirectory(path, { recursive: true }).pipe(mapSkillError(operation))
  return yield* fs.realPath(path).pipe(mapSkillError(operation))
}, Effect.provide(BunServices.layer))

const ManifestJson = Schema.Record(Schema.String, Schema.String)
const decodeManifest = Schema.decodeUnknownEffect(Schema.fromJsonString(ManifestJson))
const encodeManifest = Schema.encodeEffect(Schema.fromJsonString(ManifestJson))

const parseManifestText = (operation: string, text: string) =>
  decodeManifest(text).pipe(
    Effect.mapError(skillError(operation)),
    Effect.map(value => new Map(Object.entries(value))),
  )

const readManifest = Effect.fn('Skills.readManifest')(function* (managedDir: string) {
  const fs = yield* FileSystem.FileSystem
  const pathService = yield* Path.Path
  const text = yield* fs.readFileString(pathService.join(managedDir, '.managed.json')).pipe(
    Effect.catchIf(missing, () => Effect.undefined),
    mapSkillError('readManifest'),
  )
  return text === undefined
    ? new Map<string, string>()
    : yield* parseManifestText('readManifest', text)
}, Effect.provide(BunServices.layer))

const sortedManifestObject = (manifest: ReadonlyMap<string, string>) =>
  Object.fromEntries(
    [...manifest.entries()].toSorted(([left], [right]) =>
      left < right ? -1 : left > right ? 1 : 0,
    ),
  )

let temporaryCounter = 0

const temporaryPath = Effect.fn('Skills.temporaryPath')(function* (root: string) {
  const pathService = yield* Path.Path
  const nanos = yield* Clock.monotonicTimeNanos
  const id = temporaryCounter
  temporaryCounter += 1
  return pathService.join(root, `.tmp-${nanos.toString(16)}-${id}`)
})

const writeManifest = Effect.fn('Skills.writeManifest')(function* (
  managedDir: string,
  manifest: ReadonlyMap<string, string>,
) {
  const fs = yield* FileSystem.FileSystem
  const pathService = yield* Path.Path
  const target = pathService.join(managedDir, '.managed.json')
  const temporary = yield* temporaryPath(managedDir)
  const manifestText = yield* encodeManifest(sortedManifestObject(manifest)).pipe(
    mapSkillError('writeManifest'),
  )
  yield* fs.writeFileString(temporary, manifestText).pipe(mapSkillError('writeManifest'))
  yield* fs.rename(temporary, target).pipe(mapSkillError('writeManifest'))
})

const validBundlePath = (path: string) => {
  if (path === '' || path.startsWith('/')) return false
  const parts = path.split('/')
  if (parts.some(part => part === '..')) return false
  return parts.some(part => part !== '' && part !== '.')
}

export const managedSkills = Effect.fn('Skills.managedSkills')(function* (managedDir: string) {
  const pathService = yield* Path.Path
  const manifest = yield* readManifest(managedDir)
  const installed = new Map<string, readonly [string, boolean]>()
  for (const [name, hash] of manifest) {
    installed.set(name, [hash, yield* pathExists(pathService.join(managedDir, name, SKILL_FILE))])
  }
  return installed
}, Effect.provide(BunServices.layer))

export const applySkills = Effect.fn('Skills.applySkills')(function* (
  managedDir: string,
  put: ReadonlyArray<SkillBundle>,
  remove: ReadonlyArray<string>,
) {
  for (const name of remove) {
    if (!validSkillName(name)) {
      return yield* invalidSkill('applySkills', `Invalid skill name: ${name}`)
    }
  }
  const fs = yield* FileSystem.FileSystem
  const pathService = yield* Path.Path
  const manifest = yield* readManifest(managedDir)
  yield* fs.makeDirectory(managedDir, { recursive: true }).pipe(mapSkillError('applySkills'))
  const skipped: Array<string> = []

  for (const bundle of put) {
    if (!validSkillName(bundle.name)) {
      return yield* invalidSkill('applySkills', `Invalid skill name: ${bundle.name}`)
    }
    for (const file of bundle.files) {
      if (!validBundlePath(file.path)) {
        return yield* invalidSkill('applySkills', `Invalid skill file path: ${file.path}`)
      }
    }
    const destination = pathService.join(managedDir, bundle.name)
    const destinationExists = yield* pathEntryExists(destination)
    if (destinationExists && !manifest.has(bundle.name)) {
      skipped.push(bundle.name)
      continue
    }

    const temporary = yield* temporaryPath(managedDir)
    yield* Effect.gen(function* () {
      yield* fs.makeDirectory(temporary)
      for (const file of bundle.files) {
        const path = pathService.join(temporary, file.path)
        yield* fs.makeDirectory(pathService.dirname(path), { recursive: true })
        yield* fs.writeFile(path, file.content)
        yield* fs.chmod(path, file.mode)
      }
      if (destinationExists) yield* fs.remove(destination, { recursive: true, force: true })
      yield* fs.rename(temporary, destination)
    }).pipe(mapSkillError('applySkills'))
    manifest.set(bundle.name, bundle.hash)
    yield* writeManifest(managedDir, manifest)
  }

  for (const name of remove) {
    if (!manifest.delete(name)) continue
    yield* fs.remove(pathService.join(managedDir, name), { recursive: true }).pipe(
      Effect.catchIf(missing, () => Effect.void),
      mapSkillError('applySkills'),
    )
    yield* writeManifest(managedDir, manifest)
  }
  return skipped
}, Effect.provide(BunServices.layer))

export const forgetLegacyManaged = Effect.fn('Skills.forgetLegacyManaged')(function* (
  sharedDir: string,
) {
  const fs = yield* FileSystem.FileSystem
  const pathService = yield* Path.Path
  const text = yield* fs.readFileString(pathService.join(sharedDir, '.managed.json')).pipe(
    Effect.catchIf(missing, () => Effect.undefined),
    mapSkillError('forgetLegacyManaged'),
  )
  if (text === undefined) return
  const manifest = yield* parseManifestText('forgetLegacyManaged', text)
  yield* Effect.gen(function* () {
    for (const name of manifest.keys()) {
      if (!validSkillName(name)) continue
      yield* fs.remove(pathService.join(sharedDir, name), { recursive: true, force: true })
    }
    yield* fs.remove(pathService.join(sharedDir, '.managed.json'))
  }).pipe(mapSkillError('forgetLegacyManaged'))
}, Effect.provide(BunServices.layer))

export const removeDetectedSkill = Effect.fn('Skills.removeDetectedSkill')(function* (
  sharedDir: string,
  folder: string,
) {
  if (!validSkillName(folder)) {
    return yield* invalidSkill('removeDetectedSkill', `Invalid skill name: ${folder}`)
  }
  const fs = yield* FileSystem.FileSystem
  const pathService = yield* Path.Path
  const path = pathService.join(sharedDir, folder)
  const metadata = yield* fs
    .lstat(path)
    .pipe(
      Effect.mapError(error =>
        error.message.includes('ENOENT') || missing(error)
          ? invalidSkill('removeDetectedSkill', `File not found: ${folder}`)
          : skillError('removeDetectedSkill')(error),
      ),
    )
  yield* fs
    .remove(path, { recursive: metadata.type === 'Directory' })
    .pipe(mapSkillError('removeDetectedSkill'))
}, Effect.provide(BunServices.layer))

const readSkillDirectory: (
  root: string,
  dir: string,
  files: Array<SkillFile>,
) => Effect.Effect<
  void,
  SkillError | PlatformError.PlatformError,
  FileSystem.FileSystem | Path.Path
> = Effect.fn('Skills.readSkillDirectory')(function* (
  root: string,
  dir: string,
  files: Array<SkillFile>,
) {
  const fs = yield* FileSystem.FileSystem
  const pathService = yield* Path.Path
  const names = yield* fs.readDirectory(dir)
  for (const name of names) {
    const path = pathService.join(dir, name)
    const metadata = yield* fs.lstat(path)
    if (metadata.type === 'Directory') {
      yield* readSkillDirectory(root, path, files)
    } else if (metadata.type === 'File') {
      const relative = path.slice(root.length).replace(/^[/\\]+/, '')
      files.push({
        path: relative,
        mode: metadata.mode & 0o777,
        content: yield* fs.readFile(path),
      })
    } else {
      return yield* skillError('readDetectedSkill')(
        new Error(`unsupported file type (including symlinks): ${path}`),
      )
    }
  }
})

export const readDetectedSkill = Effect.fn('Skills.readDetectedSkill')(function* (
  sharedDir: string,
  folder: string,
) {
  if (!validSkillName(folder)) {
    return yield* invalidSkill('readDetectedSkill', `Invalid skill name: ${folder}`)
  }
  const fs = yield* FileSystem.FileSystem
  const pathService = yield* Path.Path
  const root = yield* fs
    .realPath(pathService.join(sharedDir, folder))
    .pipe(
      Effect.mapError(error =>
        error.message.includes('ENOENT') || missing(error)
          ? invalidSkill('readDetectedSkill', `File not found: ${folder}`)
          : skillError('readDetectedSkill')(error),
      ),
    )
  return yield* Effect.gen(function* () {
    const files: Array<SkillFile> = []
    yield* readSkillDirectory(root, root, files)
    return files
  }).pipe(mapSkillError('readDetectedSkill'))
}, Effect.provide(BunServices.layer))

export const scanSkills = Effect.fn('Skills.scanSkills')(function* (dir: string, managed: boolean) {
  const fs = yield* FileSystem.FileSystem
  const pathService = yield* Path.Path
  const names = yield* fs.readDirectory(dir).pipe(
    Effect.catchIf(missing, () => Effect.succeed<Array<string>>([])),
    mapSkillError('scanSkills'),
  )
  const skills: Array<SkillEntry> = []
  for (const name of names) {
    if (name.startsWith('.')) continue
    const location = pathService.join(dir, name, SKILL_FILE)
    const content = yield* fs.readFileString(location).pipe(Effect.orElseSucceed(() => undefined))
    if (content === undefined) continue
    const frontmatter = parseFrontmatter(content)
    if (frontmatter === undefined) continue
    skills.push({
      name: frontmatter.name,
      description: frontmatter.description,
      location,
      managed,
    })
  }
  return skills
}, Effect.provide(BunServices.layer))

export const skillCatalog = Effect.fn('Skills.skillCatalog')(function* (
  managedDir: string,
  sharedDir: string,
) {
  const skills = [...(yield* scanSkills(managedDir, true))]
  for (const detected of yield* scanSkills(sharedDir, false)) {
    if (!skills.some(managedSkill => managedSkill.name === detected.name)) {
      skills.push(detected)
    }
  }
  skills.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0))
  return skills
}, Effect.provide(BunServices.layer))
