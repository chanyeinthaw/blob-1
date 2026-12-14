import { coreFile } from '../assets.ts'
import { Effect, FileSystem, Path } from 'effect'
import { SqlClient } from 'effect/sql'
import { Hex } from 'effect/encoding'
import type { BotSkill, SkillMode } from '@blob-1/contracts'
import { Settings, problem } from '../shared/services.ts'
import { ok, rpc } from '../web/rpc.ts'
import { sha } from '../shared/crypto.ts'
import { text } from '../shared/encoding.ts'
import { safePath, type Asset } from '../shared/archive.ts'
import { download, resolveGithub } from './github.ts'

const frontmatter = (files: readonly Asset[]) => {
  const file = files.find(f => f.path === 'SKILL.md')
  if (!file) return
  const header = text(file.content)
    .replaceAll('\r\n', '\n')
    .match(/^---\n([\s\S]*?)\n---(?:\n|$)/)?.[1]
  const field = (key: string) =>
    header
      ?.split('\n')
      .find(s => s.startsWith(key + ':'))
      ?.slice(key.length + 1)
      .trim()
      .replace(/^['"]|['"]$/g, '')
  const name = field('name'),
    description = field('description')
  if (name && description && !name.startsWith('.') && !name.includes('/'))
    return { name, description }
}
const readDirectory = Effect.fn('skills.readDirectory')(function* (dir: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const files: Asset[] = []
  for (const file of yield* fs.readDirectory(dir, { recursive: true })) {
    const location = path.join(dir, file)
    const stat = yield* fs.lstat(location)
    if (stat.type === 'SymbolicLink') return yield* problem('Symlink inside skill')
    if (stat.type === 'File')
      files.push({ path: file, content: yield* fs.readFile(location), mode: stat.mode & 0o777 })
  }
  return files
})
const write = Effect.fn('skills.write')(function* (name: string, files: readonly Asset[]) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const dir = path.join((yield* Settings).dataDir, 'skills', name)
  if (!safePath(name) || name.includes('/')) return yield* problem('Invalid skill name')
  const staging = yield* fs.makeTempDirectoryScoped({ directory: path.dirname(dir) })
  for (const f of files) {
    if (!safePath(f.path)) return yield* problem('Invalid skill path')
    const file = path.join(staging, f.path)
    yield* fs.makeDirectory(path.dirname(file), { recursive: true })
    yield* fs.writeFile(file, f.content, { mode: f.mode })
  }
  yield* fs.remove(dir, { recursive: true, force: true })
  yield* fs.rename(staging, dir)
}, Effect.scoped)
const putSkill = Effect.fn('skills.save')(function* (files: readonly Asset[]) {
  const meta = frontmatter(files)
  if (!meta) return yield* problem('Invalid SKILL.md')
  const sql = yield* SqlClient.SqlClient
  const { name, description } = meta
  const hash = Hex.encode(
    yield* sha(
      Buffer.concat(files.flatMap(f => [Buffer.from(f.path + '\0' + f.mode + '\0'), f.content])),
    ),
  )
  yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* sql`insert or replace into skills values(${name},${description},${hash})`
      for (const f of files)
        yield* sql`insert into skill_files values(${name},${f.path},${f.mode},${f.content})`
    }),
  )
  yield* write(name, files)
  return { name }
})
const stored = Effect.fn('skills.stored')(function* (name: string) {
  const sql = yield* SqlClient.SqlClient
  return yield* sql<Asset>`select path,mode,content from skill_files where skill=${name} order by path`
})
export const seed = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const sql = yield* SqlClient.SqlClient
  const directory = path.join((yield* Settings).dataDir, 'skills')
  yield* fs.makeDirectory(directory, { recursive: true })
  const legacy = yield* sql`delete from skills where name='canvas-ui'
    and description like 'Launch extension Mini Apps and send interactive windows%'
    returning name`
  if (legacy.length) {
    yield* sql`update or replace bot_skill_modes set name='workspace-ui' where name='canvas-ui'`
    yield* fs.remove(path.join(directory, 'canvas-ui'), { recursive: true, force: true })
  }
  const retired = yield* sql`delete from skills where name='worker-dev'
    and description like 'Develop, register, supervise, and debug Blob-1 workers over /ws/worker%'
    returning name`
  if (retired.length)
    yield* fs.remove(path.join(directory, 'worker-dev'), { recursive: true, force: true })
  for (const { name } of yield* sql<{
    name: string
  }>`select name from skills where name not in ('extension-dev','workspace-ui')`)
    yield* write(name, yield* stored(name))
  yield* putSkill([{ path: 'SKILL.md', mode: 420, content: yield* coreFile('workspace') }])
  yield* putSkill([
    {
      path: 'SKILL.md',
      mode: 420,
      content: yield* coreFile('skill'),
    },
    {
      path: 'references/protocol.md',
      mode: 420,
      content: yield* coreFile('protocol'),
    },
  ])
})
export const skills = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const { skillsDir, dataDir } = yield* Settings
  const sql = yield* SqlClient.SqlClient
  const modes = new Map(
    (yield* sql<{
      name: string
      mode: SkillMode
    }>`select name,mode from bot_skill_modes where bot_id='default'`).map(s => [s.name, s.mode]),
  )
  const list: BotSkill[] = []
  for (const item of yield* sql<{
    name: string
    description: string
  }>`select name,description from skills`)
    list.push({
      ...item,
      mode: modes.get(item.name) ?? 'both',
      source: 'managed',
      folder: item.name,
    })
  if (yield* fs.exists(skillsDir)) {
    for (const folder of yield* fs.readDirectory(skillsDir)) {
      const file = path.join(skillsDir, folder, 'SKILL.md')
      if (folder.startsWith('.') || !(yield* fs.exists(file))) continue
      const item = frontmatter([{ path: 'SKILL.md', content: yield* fs.readFile(file), mode: 420 }])
      if (item && !list.some(s => s.name === item.name))
        list.push({ ...item, folder, source: 'detected', mode: modes.get(item.name) ?? 'both' })
    }
  }
  return list.map(s => ({
    name: s.name,
    folder: s.folder,
    description: s.description,
    source: s.source,
    mode: s.mode,
    location: path.join(
      s.source === 'managed' ? path.join(dataDir, 'skills') : skillsDir,
      s.folder,
      'SKILL.md',
    ),
  }))
})
export const readSkill = Effect.fn('skills.read')(function* (name: string) {
  const item = (yield* skills).find(s => s.name === name)
  if (!item) return yield* problem('Unknown skill')
  const files =
    item.source === 'managed'
      ? yield* stored(name)
      : yield* readDirectory((yield* Path.Path).dirname(item.location))
  const content = files.find(f => f.path === 'SKILL.md')?.content
  if (!content) return yield* problem('Missing SKILL.md')
  return { ...item, content: text(content), files: files.map(f => f.path) }
})
export const saveDirectory = Effect.fn('skills.saveDirectory')(function* (folder: string) {
  const dir = (yield* Path.Path).resolve((yield* Settings).workspace, folder)
  return yield* putSkill(yield* readDirectory(dir))
})
const preview = Effect.fn('skills.preview')(function* ({
  url,
  path,
}: {
  url: string
  path: string
}) {
  const source = yield* resolveGithub(url, path)
  const files = yield* download(source.repo, source.commit, source.path)
  const current = yield* skills
  const found = []
  for (const [folder, entries] of files) {
    const meta = frontmatter(entries)
    if (!meta) continue
    const conflict = current.find(s => s.name === meta.name)?.source ?? null
    found.push({
      ...meta,
      folder,
      files: entries.length,
      bytes: entries.reduce((n, f) => n + f.content.length, 0),
      conflict,
    })
  }
  return { ...source, skills: found }
}, Effect.timeout('120 seconds'))
export const skillRoutes = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  return [
    rpc('skills.list', () => skills.pipe(Effect.map(items => ({ skills: items })))),
    rpc('skills.read', p => readSkill(p.name)),
    rpc('skills.adopt', p =>
      Effect.gen(function* () {
        const entry = (yield* skills).find(
          s => (s.name === p.name || s.folder === p.name) && s.source === 'detected',
        )
        if (!entry) return yield* problem('Unknown detected skill')
        return yield* saveDirectory(path.dirname(entry.location))
      }),
    ),
    rpc('skills.remove', p =>
      Effect.gen(function* () {
        const entry = (yield* skills).find(s => s.name === p.name)
        if (!entry) return yield* problem('Unknown skill')
        yield* fs.remove(path.dirname(entry.location), { recursive: true })
        yield* sql`delete from skills where name=${p.name}`
        yield* sql`delete from bot_skill_modes where bot_id='default' and name=${p.name}`
        return ok
      }),
    ),
    rpc('skills.setMode', p =>
      (p.mode === 'both'
        ? sql`delete from bot_skill_modes where bot_id='default' and name=${p.name}`
        : sql`insert or replace into bot_skill_modes values('default',${p.name},${p.mode})`
      ).pipe(Effect.as(ok)),
    ),
    rpc('skills.githubPreview', preview),
    rpc('skills.githubImport', p =>
      Effect.gen(function* () {
        const files = yield* download(p.repo, p.commit, '').pipe(Effect.timeout('120 seconds'))
        const imported = []
        for (const folder of p.folders) {
          const entries = files.get(folder)
          if (!entries) return yield* problem('Unknown skill folder')
          imported.push((yield* putSkill(entries)).name)
        }
        return { imported }
      }),
    ),
  ] as const
})
