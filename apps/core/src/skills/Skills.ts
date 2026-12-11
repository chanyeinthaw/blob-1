import { BunServices } from '@effect/platform-bun'
import { Context, Effect, FileSystem, Layer, Path, Semaphore } from 'effect'
import { Digest } from 'effect/crypto'
import { UserDirectories } from 'effect/persistence'

import {
  applySkills,
  forgetLegacyManaged,
  managedSkills,
  prepareDirectory,
  readDetectedSkill,
  removeDetectedSkill,
  scanSkills,
  skillCatalog,
} from './files.ts'
import {
  fetchGitHubSkills,
  findGitHubSkills,
  withGitHubTimeout,
  type GitHubEndpoints,
} from './github.ts'
import { SkillStore, type SkillStoreService } from './store.ts'
import {
  allowsChat,
  allowsTask,
  invalidSkill,
  parseFrontmatter,
  SKILL_FILE,
  skillError,
  validSkillName,
  type AgentSkill,
  type GitHubSkillPreview,
  type GitHubSource,
  type SkillBundle,
  type SkillDetail,
  type SkillEntry,
  type SkillError,
  type SkillFile,
  type SkillInfo,
  type SkillMode,
} from './types.ts'

const MAX_SKILL_SAVE_BYTES = 32 << 20
const textEncoder = new TextEncoder()

export interface SkillsConfig {
  readonly agentId: string
  readonly dataDir: string
  readonly detectedDir?: string
  readonly github?: GitHubEndpoints
}

export interface SkillsService {
  readonly agentId: string
  readonly managedDir: string
  readonly detectedDir: string
  readonly entries: Effect.Effect<ReadonlyArray<SkillEntry>, SkillError>
  readonly usableEntries: (
    use: 'chat' | 'task',
  ) => Effect.Effect<ReadonlyArray<SkillEntry>, SkillError>
  readonly list: Effect.Effect<ReadonlyArray<AgentSkill>, SkillError>
  readonly read: (name: string) => Effect.Effect<SkillDetail, SkillError>
  readonly save: (workspace: string, path: string) => Effect.Effect<string, SkillError>
  readonly adopt: (name: string) => Effect.Effect<ReadonlyArray<AgentSkill>, SkillError>
  readonly remove: (name: string) => Effect.Effect<ReadonlyArray<AgentSkill>, SkillError>
  readonly setMode: (
    name: string,
    mode: SkillMode,
  ) => Effect.Effect<ReadonlyArray<AgentSkill>, SkillError>
  readonly importFromAgent: (
    fromAgentId: string,
    names: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlyArray<AgentSkill>, SkillError>
  readonly previewGitHub: (
    url: string,
    path: string,
  ) => Effect.Effect<readonly [GitHubSource, ReadonlyArray<GitHubSkillPreview>], SkillError>
  readonly importGitHub: (
    url: string,
    path: string,
    names: ReadonlyArray<string> | undefined,
  ) => Effect.Effect<ReadonlyArray<AgentSkill>, SkillError>
  readonly importGitHubCommit: (
    repo: string,
    commit: string,
    folders: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlyArray<AgentSkill>, SkillError>
  readonly sync: Effect.Effect<ReadonlyArray<string>, SkillError>
}

export class Skills extends Context.Service<Skills, SkillsService>()('@blob-1/core/skills/Skills') {
  static readonly layer = (config: SkillsConfig) =>
    Layer.effect(
      Skills,
      Effect.gen(function* () {
        const pathService = yield* Path.Path
        const userDirectories = yield* UserDirectories.UserDirectories
        const managedDir = yield* prepareDirectory(
          'Skills.prepareManagedDir',
          pathService.join(config.dataDir, 'agents', config.agentId, 'skills'),
        )
        let detectedInput = config.detectedDir
        if (detectedInput === undefined) {
          const home = yield* userDirectories.home.pipe(
            Effect.mapError(skillError('Skills.prepareDetectedDir')),
          )
          detectedInput = pathService.join(home, '.agents', 'skills')
        }
        const detectedDir = yield* prepareDirectory('Skills.prepareDetectedDir', detectedInput)
        return yield* makeSkills(config, managedDir, detectedDir)
      }).pipe(Effect.provide(Layer.mergeAll(BunServices.layer, UserDirectories.layer))),
    ).pipe(Layer.provide(SkillStore.layer))
}

const compareText = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0)

const hashFiles = Effect.fnUntraced(function* (files: ReadonlyArray<SkillFile>) {
  const digest = yield* Digest.Digest
  const zero = Uint8Array.of(0)
  const parts: Array<Uint8Array> = []
  let size = 0
  const push = (bytes: Uint8Array) => {
    parts.push(bytes)
    size += bytes.length
  }
  for (const file of files) {
    push(textEncoder.encode(file.path))
    push(zero)
    push(textEncoder.encode(String(file.mode)))
    push(zero)
    push(textEncoder.encode(String(file.content.length)))
    push(zero)
    push(file.content)
  }
  const concatenated = new Uint8Array(size)
  let offset = 0
  for (const part of parts) {
    concatenated.set(part, offset)
    offset += part.length
  }
  return yield* digest.digestHex(Digest.sha256, concatenated)
}, Effect.provide(Digest.layerWebCrypto))

const decodeUtf8 = (bytes: Uint8Array) => new TextDecoder('utf-8', { fatal: true }).decode(bytes)

const storeBundle = Effect.fn('Skills.storeBundle')(function* (
  store: SkillStoreService,
  agentId: string,
  input: ReadonlyArray<SkillFile>,
) {
  const files = input.toSorted((left, right) => compareText(left.path, right.path))
  const skill = files.find(file => file.path === SKILL_FILE)
  if (skill === undefined) {
    return yield* invalidSkill('storeBundle', 'missing SKILL.md')
  }
  const content = yield* Effect.try({
    try: () => decodeUtf8(skill.content),
    catch: skillError('storeBundle'),
  })
  const frontmatter = parseFrontmatter(content)
  if (frontmatter === undefined) {
    return yield* invalidSkill('storeBundle', 'invalid SKILL.md frontmatter')
  }
  if (!validSkillName(frontmatter.name)) {
    return yield* invalidSkill('storeBundle', 'invalid skill name')
  }
  const info: SkillInfo = {
    name: frontmatter.name,
    description: frontmatter.description,
    hash: yield* hashFiles(files),
  }
  yield* store.putSkill(agentId, info, files)
  return frontmatter.name
})

const usableSkills = (
  catalog: ReadonlyArray<SkillEntry>,
  modes: ReadonlyMap<string, SkillMode>,
  use: 'chat' | 'task',
) =>
  catalog.filter(skill => {
    const mode = modes.get(skill.name) ?? 'both'
    return use === 'chat' ? allowsChat(mode) : allowsTask(mode)
  })

const workspacePathInvalid = (path: string) =>
  path === '' ||
  path.startsWith('/') ||
  path.split('/').some(part => part === '' || part === '.' || part === '..')

const scanWorkspaceSkill = Effect.fnUntraced(function* (
  root: string,
  prefix: string,
  files: Array<SkillFile>,
  size: { total: number },
) {
  const fs = yield* FileSystem.FileSystem
  const pathService = yield* Path.Path
  const pending = [{ dir: root, prefix }]
  while (pending.length > 0) {
    const current = pending.pop()
    if (current === undefined) break
    const names = yield* fs.readDirectory(current.dir)
    for (const name of names) {
      const path = pathService.join(current.dir, name)
      const relative = current.prefix === '' ? name : `${current.prefix}/${name}`
      const metadata = yield* fs.lstat(path)
      if (metadata.type === 'Directory') {
        pending.push({ dir: path, prefix: relative })
      } else if (metadata.type === 'File') {
        size.total += Number(metadata.size)
        if (size.total > MAX_SKILL_SAVE_BYTES) {
          return yield* skillError('readWorkspaceFolder')(
            new Error('skill folder is too large to save'),
          )
        }
        files.push({
          path: relative,
          mode: (metadata.mode & 0o111) !== 0 ? 0o755 : 0o644,
          content: yield* fs.readFile(path),
        })
      } else {
        return yield* skillError('readWorkspaceFolder')(
          new Error(`${relative} is a link or special file; skills must be plain files`),
        )
      }
    }
  }
})

const readWorkspaceFolder = Effect.fn('Skills.readWorkspaceFolder')(function* (
  workspace: string,
  path: string,
) {
  if (workspacePathInvalid(path)) {
    return yield* invalidSkill(
      'readWorkspaceFolder',
      'path must be a workspace-relative folder without ..',
    )
  }
  const fs = yield* FileSystem.FileSystem
  const pathService = yield* Path.Path
  const root = pathService.join(workspace, path)
  const rootStat = yield* fs.stat(root).pipe(Effect.orElseSucceed(() => undefined))
  if (rootStat?.type !== 'Directory') {
    return yield* invalidSkill(
      'readWorkspaceFolder',
      `could not read '${path}': missing or not a folder`,
    )
  }
  const files: Array<SkillFile> = []
  const size = { total: 0 }
  yield* scanWorkspaceSkill(root, '', files, size).pipe(
    Effect.mapError(skillError('readWorkspaceFolder')),
  )
  return files
}, Effect.provide(BunServices.layer))

const skillBody = (content: string) => {
  if (!content.startsWith('---')) return content.trim()
  const rest = content.slice(3)
  const end = rest.indexOf('\n---')
  if (end === -1) return content.trim()
  const after = rest.slice(end + 4)
  const newline = after.indexOf('\n')
  return (newline === -1 ? '' : after.slice(newline + 1)).trim()
}

const makeSkills = Effect.fn('Skills.make')(function* (
  config: SkillsConfig,
  managedDir: string,
  detectedDir: string,
) {
  const store = yield* SkillStore
  const pathService = yield* Path.Path
  const lock = yield* Semaphore.make(1)

  const entries = skillCatalog(managedDir, detectedDir)

  const listFromEntries = Effect.fn('Skills.listFromEntries')(function* (
    agentId: string,
    catalog: ReadonlyArray<SkillEntry>,
  ) {
    const modes = yield* store.modes(agentId)
    const skills: Array<AgentSkill> = []
    for (const entry of catalog) {
      const folder = pathService.basename(pathService.dirname(entry.location))
      if (folder === '') continue
      skills.push({
        name: entry.name,
        description: entry.description,
        folder,
        managed: entry.managed,
        mode: modes.get(entry.name) ?? 'both',
      })
    }
    return skills.toSorted((left, right) => compareText(left.name, right.name))
  })

  const list = Effect.fn('Skills.list')(function* () {
    return yield* listFromEntries(config.agentId, yield* entries)
  })

  const listStoredAgent = Effect.fn('Skills.listStoredAgent')(function* (agentId: string) {
    const modes = yield* store.modes(agentId)
    const managed = yield* store.skills(agentId)
    const skills: Array<AgentSkill> = managed.map(skill => ({
      name: skill.name,
      description: skill.description,
      folder: skill.name,
      managed: true,
      mode: modes.get(skill.name) ?? 'both',
    }))
    for (const entry of yield* scanSkills(detectedDir, false)) {
      if (skills.some(skill => skill.name === entry.name)) continue
      skills.push({
        name: entry.name,
        description: entry.description,
        folder: pathService.basename(pathService.dirname(entry.location)),
        managed: false,
        mode: modes.get(entry.name) ?? 'both',
      })
    }
    return skills.toSorted((left, right) => compareText(left.name, right.name))
  })

  const filesFor = (agentId: string, skill: AgentSkill) =>
    skill.managed
      ? store.skillFiles(agentId, skill.folder)
      : readDetectedSkill(detectedDir, skill.folder)

  const syncInternal = Effect.fn('Skills.sync')(function* () {
    const manifest = yield* managedSkills(managedDir)
    const skills = yield* store.skills(config.agentId)
    const put: Array<SkillBundle> = []
    for (const skill of skills) {
      const installed = manifest.get(skill.name)
      if (installed !== undefined && installed[0] === skill.hash && installed[1]) continue
      put.push({
        name: skill.name,
        hash: skill.hash,
        files: yield* store.skillFiles(config.agentId, skill.name),
      })
    }
    const remove = [...manifest.keys()].filter(name => !skills.some(skill => skill.name === name))
    const skipped = yield* applySkills(managedDir, put, remove)
    for (const name of skipped) {
      yield* Effect.logWarning(`skill ${name} skipped: a user-owned skill with this name exists`)
    }
    return skipped
  })

  const sync = lock.withPermit(syncInternal())
  const syncAndReport = syncInternal()

  const usableEntries = Effect.fn('Skills.usableEntries')(function* (use: 'chat' | 'task') {
    const modes = yield* store.modes(config.agentId)
    return usableSkills(yield* entries, modes, use)
  })

  const read = Effect.fn('Skills.read')(function* (name: string) {
    const skills = yield* list()
    const skill = skills.find(entry => entry.name === name)
    if (skill === undefined) {
      return yield* invalidSkill('Skills.read', `no skill named ${name}`)
    }
    const files = (yield* filesFor(config.agentId, skill)).toSorted((left, right) =>
      compareText(left.path, right.path),
    )
    const manifest = files.find(file => file.path === SKILL_FILE)
    if (manifest === undefined) {
      return yield* invalidSkill('Skills.read', `${name} has no ${SKILL_FILE}`)
    }
    const body = skillBody(new TextDecoder().decode(manifest.content))
    return {
      skill,
      body,
      files: files.map(file => file.path).filter(path => path !== SKILL_FILE),
    }
  })

  const save = Effect.fn('Skills.save')(function* (workspace: string, path: string) {
    return yield* lock.withPermit(
      Effect.gen(function* () {
        const files = yield* readWorkspaceFolder(workspace, path)
        const name = yield* storeBundle(store, config.agentId, files)
        yield* syncAndReport
        return name
      }),
    )
  })

  const adopt = Effect.fn('Skills.adopt')(function* (name: string) {
    return yield* lock.withPermit(
      Effect.gen(function* () {
        const skills = yield* list()
        const skill = skills.find(entry => entry.name === name)
        if (skill === undefined) {
          return yield* invalidSkill('Skills.adopt', `no skill named ${name}`)
        }
        if (skill.managed) {
          return yield* invalidSkill('Skills.adopt', `${name} is already managed`)
        }
        const files = yield* filesFor(config.agentId, skill)
        yield* storeBundle(store, config.agentId, files)
        yield* syncAndReport
        return yield* list()
      }),
    )
  })

  const remove = Effect.fn('Skills.remove')(function* (name: string) {
    return yield* lock.withPermit(
      Effect.gen(function* () {
        const skills = yield* list()
        const skill = skills.find(entry => entry.name === name)
        if (skill === undefined) {
          return yield* invalidSkill('Skills.remove', `no skill named ${name}`)
        }
        if (skill.managed) {
          const removed = yield* store.removeSkill(config.agentId, skill.folder)
          if (!removed) {
            return yield* invalidSkill('Skills.remove', `skill not found: ${name}`)
          }
          yield* syncAndReport
        } else {
          yield* removeDetectedSkill(detectedDir, skill.folder)
        }
        yield* store.clearMode(config.agentId, name)
        return yield* list()
      }),
    )
  })

  const setMode = Effect.fn('Skills.setMode')(function* (name: string, mode: SkillMode) {
    const skills = yield* list()
    if (!skills.some(skill => skill.name === name)) {
      return yield* invalidSkill('Skills.setMode', `no skill named ${name}`)
    }
    yield* store.setMode(config.agentId, name, mode)
    return yield* list()
  })

  const importFromAgent = Effect.fn('Skills.importFromAgent')(function* (
    fromAgentId: string,
    names: ReadonlyArray<string>,
  ) {
    if (fromAgentId === config.agentId) {
      return yield* invalidSkill('Skills.importFromAgent', 'choose another bot to import from')
    }
    if (names.length === 0) {
      return yield* invalidSkill('Skills.importFromAgent', 'choose at least one skill')
    }
    const available = yield* listStoredAgent(fromAgentId)
    const bundles: Array<ReadonlyArray<SkillFile>> = []
    for (const name of names) {
      const skill = available.find(entry => entry.name === name)
      if (skill === undefined) {
        return yield* invalidSkill(
          'Skills.importFromAgent',
          `${fromAgentId} has no skill named ${name}`,
        )
      }
      bundles.push(yield* filesFor(fromAgentId, skill))
    }
    return yield* lock.withPermit(
      Effect.gen(function* () {
        for (const files of bundles) yield* storeBundle(store, config.agentId, files)
        yield* syncAndReport
        return yield* list()
      }),
    )
  })

  const previewGitHub = Effect.fn('Skills.previewGitHub')(function* (url: string, path: string) {
    const existing = yield* list()
    const [source, found] = yield* withGitHubTimeout(findGitHubSkills(url, path, config.github))
    const previews = found.map(skill => ({
      skill,
      conflict: existing.find(have => have.name === skill.name)?.managed,
    }))
    return [source, previews] as const
  })

  const importGitHubCommit = Effect.fn('Skills.importGitHubCommit')(function* (
    repo: string,
    commit: string,
    folders: ReadonlyArray<string>,
  ) {
    const bundles = yield* withGitHubTimeout(
      fetchGitHubSkills(repo, commit, folders, config.github),
    )
    return yield* lock.withPermit(
      Effect.gen(function* () {
        for (const files of bundles) yield* storeBundle(store, config.agentId, files)
        yield* syncAndReport
        return yield* list()
      }),
    )
  })

  const importGitHub = Effect.fn('Skills.importGitHub')(function* (
    url: string,
    path: string,
    names: ReadonlyArray<string> | undefined,
  ) {
    const [source, found] = yield* previewGitHub(url, path)
    const folders: Array<string> = []
    if (names === undefined) {
      folders.push(...found.map(preview => preview.skill.folder))
    } else {
      for (const name of names) {
        const skill = found.find(preview => preview.skill.name === name)
        if (skill === undefined) {
          return yield* invalidSkill('Skills.importGitHub', `no skill named ${name} in the preview`)
        }
        folders.push(skill.skill.folder)
      }
    }
    return yield* importGitHubCommit(source.repo, source.commit, folders)
  })

  yield* forgetLegacyManaged(detectedDir)
  yield* lock.withPermit(syncAndReport)

  return Skills.of({
    agentId: config.agentId,
    managedDir,
    detectedDir,
    entries,
    usableEntries,
    list: list(),
    read,
    save,
    adopt,
    remove,
    setMode,
    importFromAgent,
    previewGitHub,
    importGitHub,
    importGitHubCommit,
    sync,
  })
})
