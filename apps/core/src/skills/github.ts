import { ByteSize, Effect, Schema } from 'effect'
import { HttpClient, HttpClientResponse, HttpIncomingMessage } from 'effect/http'
import { problem } from '../shared/services.ts'
import { unpack, type Asset } from '../shared/archive.ts'
const repoName = /^[\w.-]+\/[\w.-]+$/
const commitBody = HttpClientResponse.schemaBodyJson(Schema.Struct({ sha: Schema.String }))
const get = (url: string) => HttpClient.get(url, { headers: { 'user-agent': 'Blob-1' } })
const parseUrl = Effect.fn('github.parseUrl')(function* (url: string) {
  if (!URL.canParse(url)) return yield* problem('Invalid GitHub URL')
  const parsed = new URL(url)
  const [owner, name, kind, ...rest] = parsed.pathname.split('/').filter(Boolean)
  const repo = owner + '/' + name?.replace(/\.git$/, '')
  if (
    !['github.com', 'www.github.com'].includes(parsed.hostname) ||
    !owner ||
    !name ||
    !repoName.test(repo)
  )
    return yield* problem('Invalid GitHub repository')
  if (kind && !['tree', 'blob'].includes(kind))
    return yield* problem('Use a repo URL or tree/blob URL')
  return { repo, rest }
})
export const resolveGithub = Effect.fn('github.resolve')(function* (url: string, folder: string) {
  const { repo, rest } = yield* parseUrl(url)
  const parts = rest.length
    ? [...rest, ...folder.split('/').filter(Boolean)]
    : ['HEAD', folder || 'skills']
  for (let i = rest.length ? parts.length : 1; i > 0; i--) {
    const response = yield* get(
      'https://api.github.com/repos/' +
        repo +
        '/commits/' +
        encodeURIComponent(parts.slice(0, i).join('/')),
    )
    if (response.status === 404 || response.status === 422) continue
    const { sha } = yield* commitBody(yield* HttpClientResponse.filterStatusOk(response))
    return {
      repo,
      commit: sha,
      path: parts
        .slice(i)
        .join('/')
        .replace(/(^|\/)SKILL\.md$/, '')
        .replace(/^\/+|\/+$/g, ''),
    }
  }
  return yield* problem('No accessible branch, tag or commit matches this GitHub URL')
})
const strip = (s: string) => s.slice(s.indexOf('/') + 1)
export const download = Effect.fn('github.download')(function* (
  repo: string,
  commit: string,
  prefix: string,
) {
  if (!repoName.test(repo) || !/^([a-f0-9]{40})$/i.test(commit))
    return yield* problem('Invalid repository or commit')
  const response = yield* get(`https://codeload.github.com/${repo}/tar.gz/${commit}`).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
  )
  const data = yield* response.arrayBuffer.pipe(
    Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.mebibytes(64)),
  )
  const files = (yield* unpack(
    new Uint8Array(data),
    s => !prefix || strip(s).startsWith(prefix + '/'),
    32 << 20,
  )).map(f => ({ mode: f.mode, content: f.content, path: strip(f.path) }))
  const result = new Map<string, Asset[]>()
  for (const file of files) {
    if (file.path !== 'SKILL.md' && !file.path.endsWith('/SKILL.md')) continue
    const root = file.path.slice(0, -8)
    result.set(
      root.replace(/\/$/, ''),
      files
        .filter(f => f.path.startsWith(root))
        .map(f => ({ mode: f.mode, content: f.content, path: f.path.slice(root.length) })),
    )
  }
  if (!result.size) return yield* problem('No skills found')
  return result
})
