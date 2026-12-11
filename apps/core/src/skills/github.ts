import { Effect, Ref, Stream } from 'effect'
import { FetchHttpClient, HttpClient } from 'effect/http'

import {
  invalidSkill,
  parseFrontmatter,
  SKILL_FILE,
  skillError,
  validSkillName,
  type GitHubFoundSkill,
  type SkillError,
  type SkillFile,
} from './types.ts'

const MAX_ARCHIVE_BYTES = 64 << 20
const MAX_KEPT_BYTES = 32 << 20
const REQUEST_TIMEOUT_MS = 60_000
const OPERATION_TIMEOUT_MS = 120_000

export interface GitHubEndpoints {
  readonly apiBaseUrl?: string
  readonly codeloadBaseUrl?: string
}

interface ResolvedEndpoints {
  readonly apiBaseUrl: string
  readonly codeloadBaseUrl: string
}

interface ArchiveEntry {
  readonly path: string
  readonly mode: number
  readonly content: Uint8Array
}

const endpoints = (config: GitHubEndpoints | undefined) => ({
  apiBaseUrl: (config?.apiBaseUrl ?? 'https://api.github.com').replace(/\/+$/, ''),
  codeloadBaseUrl: (config?.codeloadBaseUrl ?? 'https://codeload.github.com').replace(/\/+$/, ''),
})

const githubError = (operation: string, message: string) => invalidSkill(operation, message)

const request = Effect.fn('Skills.GitHub.request')(function* (
  operation: string,
  url: string,
  headers?: Readonly<Record<string, string>>,
) {
  const client = (yield* HttpClient.HttpClient).pipe(HttpClient.timeout(REQUEST_TIMEOUT_MS))
  return yield* client
    .get(url, {
      headers: {
        'user-agent': 'blob-1',
        ...headers,
      },
    })
    .pipe(Effect.mapError(skillError(operation)))
})

const timed = <A>(effect: Effect.Effect<A, SkillError>) =>
  effect.pipe(
    Effect.timeoutOrElse({
      duration: OPERATION_TIMEOUT_MS,
      orElse: () => Effect.fail(githubError('github', 'GitHub took too long to answer')),
    }),
  )

// oxlint-disable-next-line eslint/complexity -- URL form encoding follows the legacy byte rules.
const encodeFormComponent = (value: string) => {
  let out = ''
  for (const byte of new TextEncoder().encode(value)) {
    if (
      (byte >= 0x41 && byte <= 0x5a) ||
      (byte >= 0x61 && byte <= 0x7a) ||
      (byte >= 0x30 && byte <= 0x39) ||
      byte === 0x2a ||
      byte === 0x2d ||
      byte === 0x2e ||
      byte === 0x5f
    ) {
      out += String.fromCharCode(byte)
    } else if (byte === 0x20) {
      out += '+'
    } else {
      out += `%${byte.toString(16).toUpperCase().padStart(2, '0')}`
    }
  }
  return out
}

const validRepoPart = (part: string | undefined) =>
  part !== undefined &&
  part !== '' &&
  part !== '.' &&
  part !== '..' &&
  /^[A-Za-z0-9._-]+$/.test(part)

const validRepo = (repo: string) => {
  const parts = repo.split('/')
  return parts.length === 2 && validRepoPart(parts[0]) && validRepoPart(parts[1])
}

const parseUrl = (raw: string) => {
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    throw githubError('github.parseUrl', 'Not a GitHub URL')
  }
  if (url.hostname !== 'github.com' && url.hostname !== 'www.github.com') {
    throw githubError('github.parseUrl', 'Not a GitHub URL')
  }
  const segments = url.pathname.split('/').filter(part => part !== '')
  const owner = segments[0]
  const name = segments[1]
  if (owner === undefined || name === undefined) {
    throw githubError('github.parseUrl', 'GitHub URL needs an owner and a repo')
  }
  let repoName = name
  while (repoName.endsWith('.git')) repoName = repoName.slice(0, -4)
  const repo = `${owner}/${repoName}`
  if (!validRepo(repo)) {
    throw githubError('github.parseUrl', 'Not a GitHub repo URL')
  }
  const rest = segments.slice(2)
  const kind = rest[0]
  if (rest.length === 0) return { repo, rest: [] }
  if ((kind === 'tree' || kind === 'blob') && rest.length > 1) {
    return { repo, rest: rest.slice(1) }
  }
  throw githubError('github.parseUrl', 'Use a repo URL or a tree/blob URL')
}

const commitFor = Effect.fn('Skills.GitHub.commitFor')(function* (
  endpointsValue: ResolvedEndpoints,
  repo: string,
  reference: string,
) {
  const response = yield* request(
    'github.commitFor',
    `${endpointsValue.apiBaseUrl}/repos/${repo}/commits/${encodeFormComponent(reference)}`,
    { accept: 'application/vnd.github.sha' },
  )
  if (response.status === 200) {
    const text = yield* response.text.pipe(Effect.mapError(skillError('github.commitFor')))
    const commit = text.trim()
    return commit.length === 40 ? commit : undefined
  }
  if (response.status === 404 || response.status === 422) return undefined
  if (response.status === 403 || response.status === 429) {
    return yield* githubError('github.commitFor', 'GitHub rate limit reached; try again later')
  }
  return yield* githubError('github.commitFor', `GitHub returned ${response.status}`)
})

const resolve = Effect.fn('Skills.GitHub.resolve')(function* (
  endpointsValue: ResolvedEndpoints,
  repo: string,
  rest: ReadonlyArray<string>,
) {
  if (rest.length === 0) {
    const commit = yield* commitFor(endpointsValue, repo, 'HEAD')
    if (commit === undefined) {
      return yield* githubError('github.resolve', 'repo not found')
    }
    return [commit, ''] as const
  }
  for (let split = 1; split <= rest.length; split += 1) {
    const reference = rest.slice(0, split).join('/')
    const commit = yield* commitFor(endpointsValue, repo, reference)
    if (commit !== undefined) return [commit, rest.slice(split).join('/')] as const
  }
  return yield* githubError('github.resolve', `no branch, tag or commit of ${repo} matches the URL`)
})

const tarString = (bytes: Uint8Array, start: number, end: number) => {
  const slice = bytes.subarray(start, end)
  let length = slice.indexOf(0)
  if (length === -1) length = slice.length
  return new TextDecoder().decode(slice.subarray(0, length))
}

const tarNumber = (bytes: Uint8Array, start: number, end: number) => {
  const first = bytes[start]
  if (first !== undefined && (first & 0x80) !== 0) {
    let value = 0n
    for (let index = start + 1; index < end; index += 1) {
      value = (value << 8n) | BigInt(bytes[index] ?? 0)
    }
    return Number(value)
  }
  const text = tarString(bytes, start, end).trim()
  if (text === '') return 0
  return Number.parseInt(text, 8)
}

const parsePaxPath = (data: Uint8Array) => {
  const decoder = new TextDecoder()
  let position = 0
  let path: string | undefined
  while (position < data.length) {
    let space = position
    while (space < data.length && data[space] !== 0x20) space += 1
    if (space === data.length) break
    const length = Number.parseInt(decoder.decode(data.subarray(position, space)), 10)
    if (!Number.isSafeInteger(length) || length <= 0 || position + length > data.length) break
    const record = data.subarray(space + 1, position + length - 1)
    const equals = record.indexOf(0x3d)
    if (equals !== -1 && decoder.decode(record.subarray(0, equals)) === 'path') {
      path = decoder.decode(record.subarray(equals + 1))
    }
    position += length
  }
  return path
}

const validTarChecksum = (header: Uint8Array) => {
  const stored = tarNumber(header, 148, 156)
  let checksum = 0
  for (let index = 0; index < 512; index += 1) {
    checksum += index >= 148 && index < 156 ? 0x20 : (header[index] ?? 0)
  }
  return stored === checksum
}

interface RawEntry {
  readonly path: string
  readonly type: string
  readonly mode: number
  readonly content: Uint8Array
}

// oxlint-disable-next-line eslint/complexity -- tar parsing follows the legacy edge-case structure.
const rawTarEntries = (tar: Uint8Array) => {
  const entries: Array<RawEntry> = []
  let offset = 0
  let longName: string | undefined
  let paxPath: string | undefined
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512)
    if (header.every(byte => byte === 0)) break
    if (!validTarChecksum(header)) throw new Error('invalid tar archive')
    const size = tarNumber(header, 124, 136)
    if (!Number.isSafeInteger(size) || size < 0 || offset + 512 + size > tar.length) {
      throw new Error('invalid tar archive')
    }
    const type = String.fromCharCode(header[156] ?? 0)
    const magic = tarString(header, 257, 262)
    const prefix = magic === 'ustar' ? tarString(header, 345, 500) : ''
    const name = tarString(header, 0, 100)
    const content = tar.subarray(offset + 512, offset + 512 + size)
    offset += 512 + Math.ceil(size / 512) * 512

    if (type === 'L') {
      longName = new TextDecoder().decode(content).replace(/\0+$/, '')
      continue
    }
    if (type === 'x') {
      paxPath = parsePaxPath(content) ?? paxPath
      entries.push({ path: name, type, mode: 0, content: new Uint8Array() })
      continue
    }

    let path = paxPath ?? longName ?? (prefix === '' ? name : `${prefix}/${name}`)
    longName = undefined
    paxPath = undefined
    entries.push({
      path,
      type,
      mode: tarNumber(header, 100, 108),
      content: new Uint8Array(content),
    })
  }
  return entries
}

const gunzip = (archive: Uint8Array) =>
  Effect.tryPromise({
    try: async () => {
      const copy = new Uint8Array(archive.length)
      copy.set(archive)
      const stream = new Blob([copy.buffer]).stream().pipeThrough(new DecompressionStream('gzip'))
      return new Uint8Array(await new Response(stream).arrayBuffer())
    },
    catch: skillError('github.download'),
  })

const unpackTar = (tar: Uint8Array, keep: (path: string) => boolean) => {
  const entries: Array<ArchiveEntry> = []
  let kept = 0
  for (const entry of rawTarEntries(tar)) {
    const slash = entry.path.indexOf('/')
    if (slash === -1) continue
    const path = entry.path.slice(slash + 1).replace(/\/+$/, '')
    if (path === '' || !keep(path)) continue
    if (entry.type === '5' || entry.type === 'g' || entry.type === 'x') continue
    if (entry.type !== '0' && entry.type !== '\0') {
      throw new Error(`${path} is a link or special file; skills must be plain files`)
    }
    kept += entry.content.length
    if (kept > MAX_KEPT_BYTES) throw new Error('skills are too large')
    entries.push({
      path,
      mode: (entry.mode & 0o111) !== 0 ? 0o755 : 0o644,
      content: entry.content,
    })
  }
  return entries
}

const download = Effect.fn('Skills.GitHub.download')(function* (
  endpointsValue: ResolvedEndpoints,
  repo: string,
  commit: string,
  keep: (path: string) => boolean,
) {
  const response = yield* request(
    'github.download',
    `${endpointsValue.codeloadBaseUrl}/${repo}/tar.gz/${commit}`,
  )
  if (!(response.status >= 200 && response.status < 300)) {
    return yield* githubError(
      'github.download',
      `GitHub returned ${response.status} for the archive`,
    )
  }
  const downloaded = yield* Ref.make(0)
  const chunks = yield* response.stream.pipe(
    Stream.mapEffect(chunk =>
      Effect.gen(function* () {
        yield* Ref.update(downloaded, current => current + chunk.length)
        const size = yield* Ref.get(downloaded)
        if (size > MAX_ARCHIVE_BYTES) {
          return yield* githubError('github.download', 'repository archive is too large')
        }
        return chunk
      }),
    ),
    Stream.runCollect,
    Effect.mapError(skillError('github.download')),
  )
  let size = 0
  for (const chunk of chunks) size += chunk.length
  const archive = new Uint8Array(size)
  let position = 0
  for (const chunk of chunks) {
    archive.set(chunk, position)
    position += chunk.length
  }
  const tar = yield* gunzip(archive)
  return yield* Effect.try({
    try: () => unpackTar(tar, keep),
    catch: skillError('github.download'),
  })
})

const joinPath = (folder: string, path: string) => (folder === '' ? path : `${folder}/${path}`)

const within = (path: string, folder: string) =>
  folder === '' || path === folder || path.startsWith(`${folder}/`)

const relative = (path: string, folder: string) =>
  folder === '' ? path : path.slice(folder.length).replace(/^\/+/, '')

const skillFolder = (path: string) => {
  if (path === SKILL_FILE) return ''
  const suffix = `/${SKILL_FILE}`
  return path.endsWith(suffix) ? path.slice(0, -suffix.length) : undefined
}

export const findGitHubSkills = Effect.fn('Skills.GitHub.find')(function* (
  url: string,
  path: string,
  config?: GitHubEndpoints,
) {
  const endpointsValue = endpoints(config)
  const parsed = yield* Effect.try({
    try: () => parseUrl(url),
    catch: skillError('github.find'),
  })
  const extra = path.trim().replace(/^\/+|\/+$/g, '')
  const rest = [...parsed.rest]
  let commit: string
  let folder: string
  if (rest.length > 0) {
    rest.push(...extra.split('/').filter(part => part !== ''))
    ;[commit, folder] = yield* resolve(endpointsValue, parsed.repo, rest)
  } else if (extra !== '') {
    const resolved = yield* resolve(endpointsValue, parsed.repo, [])
    commit = resolved[0]
    folder = extra
  } else {
    const resolved = yield* resolve(endpointsValue, parsed.repo, [])
    commit = resolved[0]
    folder = 'skills'
  }
  if (folder === SKILL_FILE || folder.endsWith(`/${SKILL_FILE}`)) {
    folder = folder.slice(0, -SKILL_FILE.length).replace(/\/+$/, '')
  }

  const entries = yield* download(endpointsValue, parsed.repo, commit, entryPath =>
    within(entryPath, folder),
  )
  const folders = new Set<string>()
  for (const entry of entries) {
    const skill = skillFolder(entry.path)
    if (skill !== undefined) folders.add(skill)
  }
  const skills: Array<GitHubFoundSkill> = []
  for (const skill of folders) {
    const manifestPath = joinPath(skill, SKILL_FILE)
    const manifest = entries.find(entry => entry.path === manifestPath)
    if (manifest === undefined) continue
    const frontmatter = parseFrontmatter(new TextDecoder().decode(manifest.content))
    if (frontmatter === undefined || !validSkillName(frontmatter.name)) continue
    const files = entries.filter(entry => within(entry.path, skill))
    skills.push({
      folder: skill,
      name: frontmatter.name,
      description: frontmatter.description,
      files: files.length,
      bytes: files.reduce((total, entry) => total + entry.content.length, 0),
    })
  }
  skills.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0))
  if (skills.length === 0) {
    return yield* githubError('github.find', `no skills found in ${parsed.repo}/${folder}`)
  }
  return [
    {
      repo: parsed.repo,
      commit,
      path: folder,
    },
    skills,
  ] as const
}, Effect.provide(FetchHttpClient.layer))

export const fetchGitHubSkills = Effect.fn('Skills.GitHub.fetch')(function* (
  repo: string,
  commit: string,
  folders: ReadonlyArray<string>,
  config?: GitHubEndpoints,
) {
  if (
    !validRepo(repo) ||
    commit.length !== 40 ||
    ![...commit].every(character => /[0-9a-fA-F]/.test(character))
  ) {
    return yield* githubError('github.fetch', 'invalid repo or commit')
  }
  if (folders.length === 0) {
    return yield* githubError('github.fetch', 'choose at least one skill')
  }
  const entries = yield* download(endpoints(config), repo, commit, path =>
    folders.some(folder => within(path, folder)),
  )
  const bundles: Array<ReadonlyArray<SkillFile>> = []
  for (const folder of folders) {
    const files = entries
      .filter(entry => within(entry.path, folder))
      .map(entry => ({
        path: relative(entry.path, folder),
        mode: entry.mode,
        content: entry.content,
      }))
    if (!files.some(file => file.path === SKILL_FILE)) {
      return yield* githubError('github.fetch', `no ${SKILL_FILE} in ${folder}`)
    }
    bundles.push(files)
  }
  return bundles
}, Effect.provide(FetchHttpClient.layer))

export const withGitHubTimeout = <A>(effect: Effect.Effect<A, SkillError>) => timed(effect)
