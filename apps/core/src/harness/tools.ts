import { Effect, FileSystem, Predicate, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { environment } from './environment.ts'
import { json } from '../shared/encoding.ts'
import { problem } from '../shared/services.ts'
import { taskTranscript } from './history.ts'
import { GithubSkillsPreview } from '@blob-1/contracts'
import { saveDirectory } from '../skills/skills.ts'
import { link, secret, secretList, share } from '../security/secrets.ts'
import type { Runtime } from '../runtime.ts'
import { num, str } from './arguments.ts'
import { webHistory } from '../web/webchat.ts'
import { context } from './context.ts'
const extensionMethod = (action: string) =>
  action === 'rotate_token' ? 'rotateToken' : action === 'set_http' ? 'setHttp' : action
const extension = Effect.fn('Tools.extension')(function* (rt: Runtime, p: Schema.JsonObject) {
  const action = str(p, 'action')
  const id = str(p, 'id')
  if (action === 'grant_secret' || action === 'revoke_secret') {
    const row = (yield* rt.extension.list).extensions.find(w => w.id === id)
    if (!row) return yield* problem('Unknown extension')
    const names = new Set(row.allowedSecrets)
    const name = str(p, 'secret')
    if (action === 'grant_secret') names.add(name)
    else names.delete(name)
    return yield* rt.action('extensions.setSecrets', { id, secrets: [...names] })
  }
  const method = extensionMethod(action)
  const data = Object.fromEntries(
    Object.entries(p).map(([key, v]) => [
      key.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase()),
      v,
    ]),
  )
  if (method === 'register') data.kind ??= 'local'
  if (method === 'setHttp') data.enabled = p.http_enabled ?? false
  return yield* rt.action('extensions.' + method, data)
})
const zoom = Effect.fn('Tools.zoom')(function* (rt: Runtime, p: Schema.JsonObject) {
  const id = p.id
  if (Predicate.isNumber(id)) return yield* rt.memory.zoom(id, num(p, 'n', 1), num(p, 'at'))
  if (!Predicate.isString(id)) return yield* problem('Expected memory ID')
  if (/^i\d+$/.test(id)) {
    const sql = yield* SqlClient.SqlClient
    return (
      (yield* sql<{
        messages: string
      }>`select messages from inbox_batches where id=${id.slice(1)}`)[0]?.messages ??
      'Unknown inbox batch'
    )
  }
  return yield* taskTranscript(id, num(p, 'at'))
})
const manage = Effect.fn('Tools.manage')(function* (rt: Runtime, p: Schema.JsonObject) {
  const action = str(p, 'action')
  if (action === 'save') return yield* json(yield* saveDirectory(str(p, 'path')))
  if (action === 'github_preview')
    return yield* rt.action('skills.githubPreview', { url: str(p, 'url'), path: str(p, 'subpath') })
  if (action === 'github_import') {
    const preview = yield* previewDecoder(
      yield* rt.action('skills.githubPreview', { url: str(p, 'url'), path: str(p, 'subpath') }),
    )
    const names = p.skills
    const folders = preview.skills
      .filter(s => !Array.isArray(names) || names.includes(s.name))
      .map(s => s.folder)
    return yield* rt.action('skills.githubImport', {
      repo: preview.repo,
      commit: preview.commit,
      folders,
    })
  }
  return yield* rt.action('skills.' + (action === 'set_mode' ? 'setMode' : action), p)
})
const previewDecoder = Schema.decodeUnknownEffect(Schema.fromJsonString(GithubSkillsPreview))
const privateFile = Effect.fn('Tools.privateFile')(function* (rt: Runtime, p: Schema.JsonObject) {
  const fs = yield* FileSystem.FileSystem
  const value = yield* secret(str(p, 'name'))
  const file = yield* fs.makeTempFile({ prefix: 'blob-secret-' })
  yield* fs.chmod(file, 0o600)
  yield* fs.writeFileString(file, value)
  const ttl = Math.max(1, Math.min(60, num(p, 'ttl_minutes', 15)))
  yield* Effect.sleep(ttl * 60000).pipe(
    Effect.ensuring(fs.remove(file, { force: true }).pipe(Effect.orDie)),
    Effect.forkIn(rt.scope),
  )
  return file
})
const lookup = Effect.fn('Tools.lookup')(function* (name: string, p: Schema.JsonObject) {
  const sql = yield* SqlClient.SqlClient
  if (name === 'channels') return 'web: dm:owner'
  if (name === 'participants') return 'owner: Owner'
  if (name === 'history')
    return yield* json(
      yield* webHistory(Number(p.before ?? Number.MAX_SAFE_INTEGER), num(p, 'limit', 50)),
    )
  if (name === 'search')
    return yield* json(
      yield* sql`select * from web_messages where instr(lower(text),lower(${str(p, 'query')}))>0 order by id desc limit ${Math.min(100, num(p, 'limit', 20))}`,
    )
  return yield* json(yield* sql`select * from web_messages where id=${String(p.message ?? '')}`)
})
export const shared = Effect.fn('Tools.shared')(function* (
  rt: Runtime,
  ctx: Effect.Success<ReturnType<typeof context>>,
  name: string,
  p: Schema.JsonObject,
  task: boolean,
) {
  const tool = ctx.dynamic.find(d => d.spec.name === name)
  if (tool) return yield* tool.invoke(p)
  switch (name) {
    case 'extension':
      return yield* extension(rt, p)
    case 'zoom':
      return yield* zoom(rt, p)
    case 'date':
      return yield* rt.memory.date(num(p, 'id'))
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
  rt: Runtime,
  ctx: Effect.Success<ReturnType<typeof context>>,
  name: string,
  p: Schema.JsonObject,
) {
  if (name === 'read' || name === 'write' || name === 'edit' || name === 'bash')
    return yield* environment[name](p)
  if (name.startsWith('mcp_')) return yield* rt.servers.execute(name, p)
  if (name === 'manage_skills') return yield* manage(rt, p)
  if (name === 'secret') return yield* privateFile(rt, p)
  if (['message', 'history', 'search', 'channels', 'participants'].includes(name))
    return yield* lookup(name, p)
  return yield* shared(rt, ctx, name, p, true)
})
