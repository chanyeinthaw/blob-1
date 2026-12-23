import { Context, Deferred, Effect, FiberMap, Predicate, Schema } from 'effect'
import { version } from '@blob-1/shared/version'
import { McpClient, McpClientError, McpProtocol, McpSchema } from 'effect/ai'
import { ChildProcess } from 'effect/process'
import { McpStore, type Server } from '@blob-1/storage/mcp'
import type { McpServerStatus, RequestPayload } from '@blob-1/contracts'
import { Settings, changed, problem, ok } from '@blob-1/shared'
import { json, stringList } from '@blob-1/shared/encoding'
import { Vault } from '@blob-1/secrets/vault'
import { accessToken } from './oauth.ts'

const map = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.String)),
)
const args = Schema.decodeUnknownEffect(Schema.Record(Schema.String, Schema.String))
const object = Schema.decodeUnknownEffect(Schema.JsonObject)
const servers = Effect.gen(function* () {
  const db = yield* McpStore
  return yield* db.list()
})
const validate = Effect.fn('Mcp.validate')(function* (p: RequestPayload<'mcp.add'>) {
  if (!p.id.trim()) return yield* problem('Missing server ID')
  if (p.transport === 'http' && (!p.url || !URL.canParse(p.url) || !/^https?:\/\//.test(p.url)))
    return yield* problem('Invalid server URL')
  if (p.transport === 'stdio' && !p.command) return yield* problem('Missing server command')
})
const save = Effect.fn('Mcp.save')(function* (p: RequestPayload<'mcp.add'>) {
  const db = yield* McpStore
  const vault = yield* Vault
  yield* validate(p)
  const env = yield* vault.seal(yield* json(p.env ?? {}))
  const headers = yield* vault.seal(yield* json(p.headers ?? {}))
  yield* db.insert({
    id: p.id,
    transport: p.transport,
    command: p.command ?? null,
    args: yield* json(p.args ?? []),
    env,
    url: p.url ?? null,
    headers,
    enabled: Number(p.enabled ?? true),
  })
})
type Protocol = Parameters<typeof McpClient.http>[0]['protocol']
const fallbackProtocols: ReadonlyArray<Protocol> = [
  // SAFETY: the client negotiates the 2025-06-18 revision through the same initialize handshake; its type lists only the newest revisions.
  // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- the adapter is runtime-compatible but outside the client's version union
  McpProtocol.v2025_06_18 as unknown as Protocol,
  // SAFETY: as above, for servers that negotiate only 2025-03-26.
  // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- the adapter is runtime-compatible but outside the client's version union
  McpProtocol.v2025_03_26 as unknown as Protocol,
]
const connectWith = Effect.fn('Mcp.connectWith')(function* (
  s: Server,
  protocol: Protocol,
  rejected: boolean,
) {
  const vault = yield* Vault
  const headers = yield* map(yield* vault.open(s.headers))
  const bearer = yield* accessToken(s.id, rejected)
  const env = yield* map(yield* vault.open(s.env))
  const command = ChildProcess.make(s.command ?? '', [...(yield* stringList(s.args))], {
    cwd: (yield* Settings).workspace,
    extendEnv: true,
    env: { ...env, BLOB_1_APP_KEY: undefined },
  })
  const transport =
    s.transport === 'stdio'
      ? yield* McpClient.stdio({ protocol, command })
      : yield* McpClient.http({
          url: s.url ?? '',
          protocol,
          headers: bearer ? { ...headers, authorization: 'Bearer ' + bearer } : headers,
        })
  const client = yield* McpClient.make({ name: 'Blob-1', version, timeout: '20 seconds' }).pipe(
    Effect.provideService(McpClient.Transport, transport),
  )
  const tools = yield* client.listTools({ timeout: '20 seconds' })
  return { client, tools }
})
type ConnectError = Effect.Error<ReturnType<typeof connectWith>>
const isVersionRejection = (error: ConnectError) =>
  McpClientError.isMcpClientError(error) && error.reason._tag === 'UnsupportedError'
const connect = (s: Server, rejected: boolean) =>
  fallbackProtocols.reduce(
    (attempt, protocol) =>
      attempt.pipe(Effect.catchIf(isVersionRejection, () => connectWith(s, protocol, false))),
    connectWith(s, McpProtocol.v2025_11_25, rejected),
  )
const encodeToolResult = Schema.encodeEffect(Schema.fromJsonString(McpSchema.CallToolResult))
const encodePrompt = Schema.encodeEffect(Schema.fromJsonString(McpSchema.GetPromptResult))
const encodeResource = Schema.encodeEffect(Schema.fromJsonString(McpSchema.ReadResourceResult))
type Connection = Effect.Success<ReturnType<typeof connect>>
type InvokeError = Effect.Error<ReturnType<typeof invoke>>
const isUnauthorized = (error: InvokeError) =>
  McpClientError.isMcpClientError(error) &&
  error.reason._tag === 'HttpError' &&
  error.reason.status === 401
const isExpired = (error: InvokeError) =>
  McpClientError.isMcpClientError(error) &&
  error.reason._tag === 'ClosedError' &&
  error.reason.sessionExpired === true
const needsRenewal = (error: InvokeError) => isUnauthorized(error) || isExpired(error)
const isRetryable = (error: InvokeError) =>
  isUnauthorized(error) ||
  (McpClientError.isMcpClientError(error) && error.reason._tag === 'ClosedError')
const invokeKind = (p: Schema.JsonObject) => p.kind ?? (p.uri !== undefined ? 'resource' : 'tool')

const invokePrompt = Effect.fn('Mcp.invokePrompt')(function* (
  client: Connection['client'],
  p: Schema.JsonObject,
) {
  const prompt = (yield* client.listPrompts()).find(t => t.name === p.name)
  if (!prompt) return yield* problem('Unknown MCP prompt')
  return yield* encodePrompt(
    yield* client.getPrompt({ prompt, arguments: yield* args(p.arguments ?? {}) }),
  )
})
const invokeTool = Effect.fn('Mcp.invokeTool')(function* (
  { client, tools }: Connection,
  p: Schema.JsonObject,
) {
  const tool = tools.find(t => t.name === (p.name ?? p.tool))
  if (!tool) return yield* problem('Unknown MCP tool')
  return yield* encodeToolResult(
    yield* client.callTool({ tool, arguments: yield* object(p.arguments ?? {}) }),
  )
})
const invoke = Effect.fn('Mcp.invoke')(function* (conn: Connection, p: Schema.JsonObject) {
  const kind = invokeKind(p)
  if (kind === 'resource')
    return yield* encodeResource(yield* conn.client.readResource({ uri: String(p.uri ?? '') }))
  if (kind === 'prompt') return yield* invokePrompt(conn.client, p)
  return yield* invokeTool(conn, p)
})
const listKindEntries = Effect.fn('Mcp.listKindEntries')(function* (
  { client, tools }: Connection,
  kind: Schema.Json | undefined,
) {
  if (kind === 'resources') return yield* client.listResources()
  if (kind === 'prompts') return yield* client.listPrompts()
  return tools
})
const search = Effect.fn('Mcp.search')(function* (
  connections: Map<string, Connection>,
  p: Schema.JsonObject,
) {
  const matches: string[] = []
  const terms = String(p.query ?? '')
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
  for (const [server, conn] of connections) {
    if (p.server && p.server !== server) continue
    for (const item of yield* listKindEntries(conn, p.kind)) {
      const line = yield* json({ server, ...item })
      if (terms.every(q => line.toLowerCase().includes(q))) matches.push(line)
    }
  }
  const offset = Predicate.isNumber(p.offset) ? p.offset : 0
  return matches.slice(offset, offset + 10).join('\n') || 'No matching MCP entries.'
})
const serverStatus = (
  s: Server,
  connection: Connection | undefined,
  error: string | undefined,
  oauth: boolean,
) =>
  !s.enabled
    ? 'disconnected'
    : connection
      ? 'connected'
      : error
        ? oauth
          ? 'needs-login'
          : 'error'
        : 'connecting'
export const mcp = Effect.gen(function* () {
  const db = yield* McpStore
  const live = new Map<string, Connection>()
  const errors = new Map<string, string>()
  const runners = yield* FiberMap.make<string>()
  const settled = new Map<string, Deferred.Deferred<void>>()
  const reconnect = Effect.fn('Mcp.reconnect')(function* (id?: string, rejected = false) {
    if (id) {
      yield* FiberMap.remove(runners, id)
      errors.delete(id)
    }
    for (const s of yield* servers) {
      if (id && s.id !== id) continue
      if (!s.enabled) continue
      const done = yield* Deferred.make<void>()
      settled.set(s.id, done)
      const run = Effect.gen(function* () {
        errors.delete(s.id)
        const connected = yield* connect(s, rejected)
        live.set(s.id, connected)
        yield* Deferred.succeed(done, undefined)
        yield* changed('mcp')
        return yield* Effect.never
      }).pipe(
        Effect.scoped,
        Effect.catch(e =>
          Effect.sync(() => {
            errors.set(s.id, e.message)
          }),
        ),
        Effect.ensuring(Deferred.succeed(done, undefined)),
        Effect.ensuring(
          Effect.gen(function* () {
            live.delete(s.id)
            yield* changed('mcp')
          }),
        ),
      )
      yield* FiberMap.run(runners, s.id, run)
    }
    return ok
  })
  const list = Effect.gen(function* () {
    const items: McpServerStatus[] = []
    for (const s of yield* servers) {
      const connection = live.get(s.id)
      const error = errors.get(s.id)
      const oauth = s.transport === 'http' && !!(s.credentials || error?.match(/401|unauthorized/i))
      const status = serverStatus(s, connection, error, oauth)
      items.push({
        id: s.id,
        transport: s.transport,
        command: s.command ?? undefined,
        url: s.url ?? undefined,
        args: yield* stringList(s.args),
        enabled: !!s.enabled,
        status,
        auth: oauth ? 'oauth' : 'none',
        toolCount: connection?.tools.length,
        error,
      })
    }
    return { servers: items }
  })
  const renewing = new Map<string, Deferred.Deferred<void>>()
  const renew = Effect.fn('Mcp.renew')(
    function* (id: string, rejected: boolean) {
      const shared = renewing.get(id)
      if (shared) yield* Deferred.await(shared)
      else {
        const mine = yield* Deferred.make<void>()
        renewing.set(id, mine)
        yield* Effect.gen(function* () {
          yield* reconnect(id, rejected)
          const done = settled.get(id)
          if (done) yield* Deferred.await(done).pipe(Effect.timeout('30 seconds'), Effect.ignore)
        }).pipe(
          Effect.ensuring(
            Effect.suspend(() => {
              renewing.delete(id)
              return Deferred.succeed(mine, undefined)
            }),
          ),
        )
      }
      const fresh = live.get(id)
      if (!fresh)
        return yield* problem(
          (rejected ? 'MCP server needs sign-in again: ' : 'MCP server could not reconnect: ') +
            (errors.get(id) ?? id),
        )
      return fresh
    },
    Effect.provideService(McpStore, db),
  )
  const execute = Effect.fn('Mcp.execute')(function* (method: string, p: Schema.JsonObject) {
    if (method === 'mcp_search') return yield* search(live, p)
    const id = String(p.server)
    const server = live.get(id)
    if (!server) return yield* problem('MCP server is not connected')
    return yield* invoke(server, p).pipe(
      Effect.catchIf(isRetryable, error =>
        Effect.gen(function* () {
          const shared = renewing.get(id)
          if (!needsRenewal(error) && shared) yield* Deferred.await(shared)
          const current = live.get(id)
          if (current && current !== server) return yield* invoke(current, p)
          if (!needsRenewal(error)) return yield* error
          return yield* invoke(yield* renew(id, isUnauthorized(error)), p)
        }),
      ),
    )
  })
  const operations = {
    list: () => list,
    add: (p: RequestPayload<'mcp.add'>) => save(p).pipe(Effect.andThen(reconnect(p.id))),
    setEnabled: (p: RequestPayload<'mcp.setEnabled'>) =>
      db.setEnabled(Number(p.enabled), p.id).pipe(Effect.andThen(reconnect(p.id))),
    reconnect: (p: RequestPayload<'mcp.reconnect'>) => reconnect(p.id),
    remove: (p: RequestPayload<'mcp.remove'>) =>
      db.remove(p.id).pipe(Effect.andThen(reconnect(p.id))),
    logout: (p: RequestPayload<'mcp.logout'>) =>
      db.clearToken(p.id).pipe(Effect.andThen(reconnect(p.id))),
  }
  yield* reconnect()
  return { operations, execute, reconnect, list }
})

export class Mcp extends Context.Service<
  Mcp,
  Pick<Effect.Success<typeof mcp>, 'list' | 'execute'>
>()('@blob-1/mcp/mcp') {}
