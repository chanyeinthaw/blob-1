import { MessengerRegistry, isLookup } from '@blob-1/messenger'
import { Actions, problem } from '@blob-1/shared'
import { Mcp } from '@blob-1/mcp'
import { Memory } from '@blob-1/memory'
import { Extensions } from '@blob-1/extensions'
import { Effect, FileSystem, Predicate, Schema } from 'effect'
import { inboxBatch } from '@blob-1/storage/events'
import { appKv } from '@blob-1/storage/appKv'
import { Environment } from '@blob-1/environment'
import { json } from '@blob-1/shared/encoding'
import { taskTranscript } from './history.ts'
import { GithubSkillsPreview } from '@blob-1/contracts'
import { saveDirectory } from '@blob-1/skills'
import { link, secret, secretList, share } from '@blob-1/secrets'
import { num, str } from '@blob-1/shared/arguments'
import { read } from '@blob-1/memory/store'
import { loadImages } from '@blob-1/messenger/images'
import { sendMessage } from '@blob-1/messenger/web'
import { context } from './context.ts'
const extensionMethod = (action: string) =>
  action === 'rotate_token' ? 'rotateToken' : action === 'set_http' ? 'setHttp' : action
const extension = Effect.fn('Tools.extension')(function* (p: Schema.JsonObject) {
  const extensions = yield* Extensions
  const action = str(p, 'action')
  const id = str(p, 'id')
  if (action === 'open')
    return yield* sendMessage({ ui: { ...p, component: 'MiniApp' } }, extensions.notifyHome)
  if (action === 'functions') return yield* json(extensions.functions.list(id))
  if (action === 'call')
    return yield* json(
      yield* extensions.functions.invoke({ ...p, extension: id }, { type: 'agent' }),
    )
  if (action === 'grant_secret' || action === 'revoke_secret') {
    const row = (yield* extensions.list).extensions.find(w => w.id === id)
    if (!row) return yield* problem('Unknown extension')
    const names = new Set(row.allowedSecrets)
    const name = str(p, 'secret')
    if (action === 'grant_secret') names.add(name)
    else names.delete(name)
    return yield* (yield* Actions)('extensions.setSecrets', { id, secrets: [...names] })
  }
  return yield* configureExtension(p, action)
})
const configureExtension = Effect.fn('Tools.configureExtension')(function* (
  p: Schema.JsonObject,
  action: string,
) {
  const method = extensionMethod(action)
  const data = Object.fromEntries(
    Object.entries(p).map(([key, v]) => [
      key.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase()),
      v,
    ]),
  )
  if (method === 'register') data.kind ??= 'local'
  if (method === 'setHttp') data.enabled = p.http_enabled ?? false
  return yield* (yield* Actions)('extensions.' + method, data)
})
const zoomMessage = Effect.fn('Tools.zoomMessage')(function* (id: number, p: Schema.JsonObject) {
  const n = num(p, 'n', 1),
    at = num(p, 'at')
  const content = yield* (yield* Memory).zoom(id, n, at)
  if (n !== 1 || at !== 0) return content
  const { meta } = yield* read(id)
  if (meta?.type !== 'message' || !meta.images?.length) return content
  return { content, images: yield* loadImages(meta.images) }
})
const zoom = Effect.fn('Tools.zoom')(function* (p: Schema.JsonObject) {
  const id = p.id
  if (Predicate.isNumber(id)) return yield* zoomMessage(id, p)
  if (!Predicate.isString(id)) return yield* problem('Expected memory ID')
  if (/^i\d+$/.test(id)) return yield* inboxBatch(id.slice(1))
  return yield* taskTranscript(id, num(p, 'at'))
})
const manage = Effect.fn('Tools.manage')(function* (p: Schema.JsonObject) {
  const action = str(p, 'action')
  if (action === 'save') return yield* json(yield* saveDirectory(str(p, 'path')))
  if (action === 'github_preview')
    return yield* (yield* Actions)('skills.githubPreview', {
      url: str(p, 'url'),
      path: str(p, 'subpath'),
    })
  if (action === 'github_import') {
    const preview = yield* previewDecoder(
      yield* (yield* Actions)('skills.githubPreview', {
        url: str(p, 'url'),
        path: str(p, 'subpath'),
      }),
    )
    const names = p.skills
    const folders = preview.skills
      .filter(s => !Array.isArray(names) || names.includes(s.name))
      .map(s => s.folder)
    return yield* (yield* Actions)('skills.githubImport', {
      repo: preview.repo,
      commit: preview.commit,
      folders,
    })
  }
  return yield* (yield* Actions)('skills.' + (action === 'set_mode' ? 'setMode' : action), p)
})
const previewDecoder = Schema.decodeUnknownEffect(Schema.fromJsonString(GithubSkillsPreview))
const privateFile = Effect.fn('Tools.privateFile')(function* (p: Schema.JsonObject) {
  const fs = yield* FileSystem.FileSystem
  const value = yield* secret(str(p, 'name'))
  const file = yield* fs.makeTempFile({ prefix: 'blob-secret-' })
  yield* fs.chmod(file, 0o600)
  yield* fs.writeFileString(file, value)
  const ttl = Math.max(1, Math.min(60, num(p, 'ttl_minutes', 15)))
  yield* Effect.sleep(ttl * 60000).pipe(
    Effect.ensuring(fs.remove(file, { force: true }).pipe(Effect.orDie)),
    Effect.forkScoped,
  )
  return file
})
export const shared = Effect.fn('Tools.shared')(function* (
  ctx: Effect.Success<ReturnType<typeof context>>,
  name: string,
  p: Schema.JsonObject,
  task: boolean,
) {
  const tool = ctx.dynamic.find(d => d.spec.name === name)
  if (tool) return yield* tool.invoke(p)
  switch (name) {
    case 'kv':
      return yield* json(yield* appKv(p))
    case 'extension':
      return yield* extension(p)
    case 'zoom':
      return yield* zoom(p)
    case 'date':
      return yield* (yield* Memory).date(num(p, 'id'))
    case 'request_secret':
      return yield* json(yield* link(str(p, 'name'), str(p, 'label')))
    case 'secrets':
      return yield* json(yield* secretList)
    case 'share_secret':
      return yield* share(
        str(p, 'name'),
        task ? str(p, 'path') : '',
        str(p, 'label'),
        num(p, 'ttl_minutes', 5),
      )
    default:
      return yield* problem('Unknown tool ' + name)
  }
})
export const taskTool = Effect.fn('Tools.task')(function* (
  ctx: Effect.Success<ReturnType<typeof context>>,
  name: string,
  p: Schema.JsonObject,
) {
  if (name === 'read' || name === 'write' || name === 'edit' || name === 'bash')
    return yield* (yield* Environment)[name](p)
  if (name.startsWith('mcp_')) return yield* (yield* Mcp).execute(name, p)
  if (name === 'manage_skills') return yield* manage(p)
  if (name === 'secret') return yield* privateFile(p)
  if (isLookup(name)) return yield* (yield* MessengerRegistry).lookup(name, p)
  return yield* shared(ctx, name, p, true)
})
