/* oxlint-disable eslint/complexity -- Connection lifecycle and OAuth state reconciliation mirror the branchy Rust state machine; splitting it would obscure parity. */
/* oxlint-disable anti-slop/no-conditional-empty-object-spread -- exactOptionalPropertyTypes requires omission when forwarding optional SDK options. */
/* oxlint-disable anti-slop/no-unsafe-dictionary-type -- MCP tool arguments are the protocol-defined arbitrary JSON object. */
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { auth, extractWWWAuthenticateParams } from '@modelcontextprotocol/sdk/client/auth.js'
import {
  StreamableHTTPClientTransport,
  StreamableHTTPError,
} from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import {
  ErrorCode,
  McpError as SdkMcpError,
  CallToolResultSchema,
  type CallToolResult,
  GetPromptResultSchema,
  type GetPromptResult,
  type Prompt,
  type ReadResourceResult,
  type Resource,
  type ResourceTemplate,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js'
import { Clock, Context, Effect, Layer, Option, Result, Semaphore } from 'effect'
import { FetchHttpClient, HttpClient, HttpClientRequest } from 'effect/http'

import { McpError, mcpError } from './errors.ts'
import {
  decodeAuthorizationState,
  isAuthorizationError,
  loginProvider,
  oauthProvider,
  oauthJsonValue,
} from './oauth.ts'
import { McpOAuthStore, type McpStoreError } from './store.ts'
import { ProcessGroupStdioTransport } from './stdio.ts'
import type {
  HttpTransportConfig,
  McpServerConfig,
  ServerDescription,
  ServerStatus,
  ToolSummary,
} from './types.ts'

const CONNECT_TIMEOUT = 30_000
const REQUEST_TIMEOUT = 60_000
const CALL_TIMEOUT = 300_000
const STATUS_TIMEOUT = 10_000
const RETRY_BACKOFF = 60_000

export interface McpPoolService {
  readonly configure: (servers: ReadonlyArray<McpServerConfig>) => Effect.Effect<void>
  readonly anyEnabled: Effect.Effect<boolean>
  readonly enabledIds: Effect.Effect<ReadonlyArray<string>>
  readonly listTools: (server: string) => Effect.Effect<ReadonlyArray<Tool>, McpError>
  readonly listResources: (server: string) => Effect.Effect<ReadonlyArray<Resource>, McpError>
  readonly listResourceTemplates: (
    server: string,
  ) => Effect.Effect<ReadonlyArray<ResourceTemplate>, McpError>
  readonly listPrompts: (server: string) => Effect.Effect<ReadonlyArray<Prompt>, McpError>
  readonly readResource: (
    server: string,
    uri: string,
  ) => Effect.Effect<ReadResourceResult, McpError>
  readonly getPrompt: (
    server: string,
    name: string,
    args?: Readonly<Record<string, unknown>>,
  ) => Effect.Effect<GetPromptResult, McpError>
  readonly callTool: (
    server: string,
    tool: string,
    args: Readonly<Record<string, unknown>>,
  ) => Effect.Effect<CallToolResult, McpError>
  readonly tools: (server: string) => Effect.Effect<ReadonlyArray<ToolSummary>, McpError>
  readonly probe: (server: string) => Effect.Effect<void>
  readonly probeEnabled: Effect.Effect<void>
  readonly serverStatuses: Effect.Effect<ReadonlyArray<ServerStatus>, McpError>
  readonly cachedServerStatuses: Effect.Effect<ReadonlyArray<ServerStatus>, McpError>
  readonly describe: (
    allowed?: (server: string) => boolean,
  ) => Effect.Effect<ReadonlyArray<ServerDescription>>
  readonly beginLogin: (server: string, redirectUrl: string) => Effect.Effect<string, McpError>
  readonly completeLogin: (
    code: string,
    csrf: string,
    issuer?: string,
  ) => Effect.Effect<string, McpError>
  readonly shutdown: Effect.Effect<void>
}

export class McpPool extends Context.Service<McpPool, McpPoolService>()(
  '@blob-1/core/mcp/pool/McpPool',
) {
  static readonly layer = (initialServers: ReadonlyArray<McpServerConfig> = []) =>
    Layer.effect(McpPool, makePool(initialServers))
}

interface Conn {
  readonly client: Client
  readonly transport: Transport
  closed: boolean
}

interface EntryState {
  conn: { readonly id: number; readonly conn: Conn } | undefined
  error: string | undefined
  needsLogin: boolean
  lastFailure: number | undefined
  toolCount: number | undefined
}

interface Entry {
  readonly config: McpServerConfig
  readonly lock: Semaphore.Semaphore
  readonly state: EntryState
}

const now = Clock.currentTimeMillis

const classifySdkError = (operation: string, cause: unknown) => {
  if (isAuthorizationError(cause)) return mcpError(operation, 'unauthorized', cause)
  if (cause instanceof StreamableHTTPError) {
    return mcpError(operation, cause.code === 401 ? 'unauthorized' : 'transport', cause)
  }
  if (cause instanceof SdkMcpError) {
    if (cause.code === ErrorCode.RequestTimeout) return mcpError(operation, 'timeout', cause)
    if (cause.code === ErrorCode.ConnectionClosed) return mcpError(operation, 'transport', cause)
    return mcpError(operation, 'request', cause)
  }
  if (cause instanceof TypeError) return mcpError(operation, 'transport', cause)
  if (
    cause instanceof Error &&
    /not connected|connection closed|stream disconnected/i.test(cause.message)
  ) {
    return mcpError(operation, 'transport', cause)
  }
  return mcpError(operation, 'request', cause)
}

const storeError = (operation: string) => (error: McpStoreError) =>
  new McpError({ operation, kind: 'store', message: error.message })

const sdkPromise = <A>(operation: string, run: (signal: AbortSignal) => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: cause => classifySdkError(operation, cause) })

const closeConn = (conn: Conn) => {
  conn.closed = true
  return Effect.ignore(
    Effect.tryPromise({
      try: () => conn.client.close(),
      catch: cause => mcpError('McpPool.close', 'transport', cause),
    }),
  )
}

const recordEqual = (x: Readonly<Record<string, string>>, y: Readonly<Record<string, string>>) => {
  const xk = Object.keys(x)
  const yk = Object.keys(y)
  return xk.length === yk.length && xk.every(key => x[key] === y[key])
}

const configEqual = (a: McpServerConfig, b: McpServerConfig) => {
  if (a.id !== b.id || a.enabled !== b.enabled || a.transport.type !== b.transport.type)
    return false
  const at = a.transport
  const bt = b.transport
  if (at.type === 'stdio') {
    if (bt.type !== 'stdio') return false
    return (
      at.command === bt.command &&
      at.args.length === bt.args.length &&
      at.args.every((arg, index) => arg === bt.args[index]) &&
      recordEqual(at.env, bt.env)
    )
  }
  if (bt.type !== 'http') return false
  return at.url === bt.url && recordEqual(at.headers, bt.headers)
}

const expandEnv = (value: string) => {
  let out = ''
  let rest = value
  for (;;) {
    const start = rest.indexOf('${')
    if (start < 0) break
    const after = rest.slice(start + 2)
    const end = after.indexOf('}')
    if (end < 0) break
    const variable = after.slice(0, end)
    const valid = /^[A-Za-z_][A-Za-z0-9_]*$/.test(variable)
    out += rest.slice(0, start)
    if (valid) {
      const replacement = process.env[variable]
      if (replacement === undefined) return { ok: false, variable } as const
      out += replacement
    } else {
      out += rest.slice(start, start + 2 + end + 1)
    }
    rest = after.slice(end + 1)
  }
  return { ok: true, value: out + rest } as const
}

type Page = { readonly nextCursor?: string | undefined }

const listAll = Effect.fn('McpPool.listAll')(function* <T, P extends Page>(
  operation: string,
  list: (cursor: string | undefined, signal: AbortSignal) => Promise<P>,
  select: (page: P) => ReadonlyArray<T>,
) {
  const items: Array<T> = []
  let cursor: string | undefined
  for (;;) {
    const page = yield* sdkPromise(operation, signal => list(cursor, signal))
    items.push(...select(page))
    if (page.nextCursor === undefined) return items
    cursor = page.nextCursor
  }
})

const listAllTools = (client: Client, operation: string) =>
  listAll(
    operation,
    (cursor, signal) => client.listTools(cursor === undefined ? undefined : { cursor }, { signal }),
    page => page.tools,
  )

const shouldInvalidate = (error: McpError) =>
  error.kind === 'transport' || error.kind === 'unauthorized' || error.kind === 'timeout'

const challengeViaInitialize = Effect.fn('McpPool.challengeViaInitialize')(function* (url: string) {
  const operation = 'McpPool.challengeViaInitialize'
  const execute = Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient.pipe(Effect.provide(FetchHttpClient.layer))
    const request = yield* HttpClientRequest.post(url, {
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
    }).pipe(
      HttpClientRequest.bodyJson({
        jsonrpc: '2.0',
        id: 0,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'blob-1', version: '0.0.0' },
        },
      }),
    )
    const response = yield* client.execute(request)
    yield* response.text.pipe(Effect.ignore)
    return response
  }).pipe(
    Effect.mapError(cause => classifySdkError(operation, cause)),
    Effect.timeoutOption(15_000),
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: 'manual' }),
    Effect.provideService(HttpClient.TracerPropagationEnabled, false),
  )
  const outcome = yield* Effect.result(execute)
  if (Result.isFailure(outcome) || Option.isNone(outcome.success)) return undefined
  const response = outcome.success.value
  if (response.status !== 401) return undefined
  const headers = new Headers()
  for (const [name, value] of Object.entries(response.headers)) headers.set(name, value)
  const challenge = extractWWWAuthenticateParams(new Response(null, { headers }))
  return {
    ...(challenge.resourceMetadataUrl === undefined
      ? {}
      : { resourceMetadataUrl: challenge.resourceMetadataUrl.href }),
    ...(challenge.scope === undefined ? {} : { scope: challenge.scope }),
  }
})

const newEntry = (config: McpServerConfig) =>
  Effect.map(Semaphore.make(1), lock => ({
    config,
    lock,
    state: {
      conn: undefined,
      error: undefined,
      needsLogin: false,
      lastFailure: undefined,
      toolCount: undefined,
    },
  }))

const makePool = Effect.fn('McpPool.make')(function* (
  initialServers: ReadonlyArray<McpServerConfig>,
) {
  const store = yield* McpOAuthStore
  const entries = new Map<string, Entry>()
  let nextConn = 0

  const makeHttpTransport = Effect.fn('McpPool.httpTransport')(function* (
    config: Omit<McpServerConfig, 'transport'> & { readonly transport: HttpTransportConfig },
  ) {
    const operation = 'McpPool.httpTransport'
    const headers: Record<string, string> = {}
    for (const [name, literal] of Object.entries(config.transport.headers)) {
      const expanded = expandEnv(literal)
      if (!expanded.ok) {
        return yield* new McpError({
          operation,
          kind: 'config',
          message: `env var '${expanded.variable}' for header '${name}' is not set`,
        })
      }
      yield* Effect.try({
        try: () => {
          const validated = new Headers([[name, expanded.value]])
          void validated
        },
        catch: () =>
          new McpError({
            operation,
            kind: 'config',
            message: `header '${name}' is invalid`,
          }),
      })
      headers[name] = expanded.value
    }
    const snapshot = yield* store.getOAuth(config.id).pipe(Effect.mapError(storeError(operation)))
    const hasOAuth = snapshot.credentials !== undefined || snapshot.registration !== undefined
    const authProvider = hasOAuth
      ? oauthProvider({
          server: config.id,
          store,
          redirectUrl: 'http://127.0.0.1/api/mcp/callback',
          interactive: false,
          persistRegistration: 'direct',
        })
      : undefined
    return yield* Effect.try({
      try: () =>
        new StreamableHTTPClientTransport(new URL(config.transport.url), {
          ...(authProvider === undefined ? {} : { authProvider }),
          requestInit: { headers },
          redirectPolicy: 'same-origin',
        }),
      catch: cause => mcpError(operation, 'connect', cause),
    })
  })

  const openConnection = Effect.fn('McpPool.openConnection')(function* (config: McpServerConfig) {
    const operation = 'McpPool.connect'
    const transport =
      config.transport.type === 'stdio'
        ? new ProcessGroupStdioTransport({
            command: config.transport.command,
            args: config.transport.args,
            env: config.transport.env,
          })
        : yield* makeHttpTransport({ ...config, transport: config.transport })
    const client = new Client({ name: 'blob-1', version: '0.0.0' }, { capabilities: {} })
    const conn: Conn = { client, transport, closed: false }
    // oxlint-disable-next-line unicorn/prefer-add-event-listener -- the SDK client exposes this callback as a property
    client.onclose = () => {
      conn.closed = true
    }
    const connected = sdkPromise(operation, signal =>
      client.connect(transport, { signal, timeout: CONNECT_TIMEOUT + 1_000 }),
    )
    const outcome = yield* Effect.result(connected.pipe(Effect.timeoutOption(CONNECT_TIMEOUT)))
    const transportDetails = () =>
      transport instanceof ProcessGroupStdioTransport ? transport.errorDetails : undefined
    if (Result.isFailure(outcome)) {
      yield* closeConn(conn)
      const details = transportDetails()
      if (details !== undefined && !outcome.failure.message.includes(details)) {
        return yield* new McpError({
          operation: outcome.failure.operation,
          kind: outcome.failure.kind,
          message: `${outcome.failure.message}; ${details}`,
        })
      }
      return yield* outcome.failure
    }
    if (Option.isNone(outcome.success)) {
      yield* closeConn(conn)
      const details = transportDetails()
      return yield* new McpError({
        operation,
        kind: 'timeout',
        message: details === undefined ? 'connect timed out' : `connect timed out; ${details}`,
      })
    }
    return conn
  })

  const connectLocked = Effect.fn('McpPool.connectLocked')(function* (entry: Entry) {
    const outcome = yield* Effect.result(openConnection(entry.config))
    const at = yield* now
    if (Result.isSuccess(outcome)) {
      nextConn += 1
      entry.state.conn = { id: nextConn, conn: outcome.success }
      entry.state.error = undefined
      entry.state.needsLogin = false
      entry.state.lastFailure = undefined
      return
    }
    const error = outcome.failure
    entry.state.needsLogin = error.kind === 'unauthorized'
    entry.state.error = error.kind === 'unauthorized' ? 'requires OAuth login' : error.message
    entry.state.lastFailure = at
  })

  const peer = Effect.fn('McpPool.peer')(function* (server: string) {
    const operation = 'McpPool.peer'
    const entry = entries.get(server)
    if (entry === undefined) {
      return yield* new McpError({
        operation,
        kind: 'config',
        message: `no MCP server '${server}'`,
      })
    }
    if (!entry.config.enabled) {
      return yield* new McpError({
        operation,
        kind: 'config',
        message: `MCP server '${server}' is disabled`,
      })
    }
    return yield* entry.lock.withPermit(
      Effect.gen(function* () {
        const existing = entry.state.conn
        if (existing !== undefined) {
          if (!existing.conn.closed) return existing
          yield* closeConn(existing.conn)
          entry.state.conn = undefined
        }
        const at = yield* now
        if (entry.state.lastFailure !== undefined && at - entry.state.lastFailure < RETRY_BACKOFF) {
          return yield* new McpError({
            operation,
            kind: 'connect',
            message: `MCP server '${server}' unavailable: ${entry.state.error ?? 'connect failed'}`,
          })
        }
        yield* connectLocked(entry)
        const connected = entry.state.conn
        if (connected !== undefined) return connected
        return yield* new McpError({
          operation,
          kind: 'connect',
          message: `MCP server '${server}' unavailable: ${entry.state.error ?? 'connect failed'}`,
        })
      }),
    )
  })

  const dropConn = Effect.fn('McpPool.dropConn')(function* (
    server: string,
    id: number,
    error: McpError,
  ) {
    const entry = entries.get(server)
    if (entry === undefined) return
    yield* entry.lock.withPermit(
      Effect.gen(function* () {
        if (entry.state.conn?.id !== id) return
        const conn = entry.state.conn.conn
        entry.state.conn = undefined
        yield* closeConn(conn)
        entry.state.lastFailure = undefined
        entry.state.needsLogin = error.kind === 'unauthorized'
        entry.state.error = error.kind === 'unauthorized' ? 'requires OAuth login' : error.message
      }),
    )
  })

  const request = Effect.fn('McpPool.request')(function* <A>(
    server: string,
    timeout: number,
    use: (client: Client) => Effect.Effect<A, McpError>,
  ) {
    const operation = 'McpPool.request'
    let acquired: { readonly id: number; readonly conn: Conn } | undefined
    const work = Effect.gen(function* () {
      acquired = yield* peer(server)
      return yield* use(acquired.conn.client)
    })
    const outcome = yield* Effect.result(work.pipe(Effect.timeoutOption(timeout)))
    if (Result.isFailure(outcome)) {
      if (shouldInvalidate(outcome.failure) && acquired !== undefined) {
        yield* dropConn(server, acquired.id, outcome.failure)
      }
      return yield* outcome.failure
    }
    if (Option.isNone(outcome.success)) {
      const timeoutError = new McpError({
        operation,
        kind: 'timeout',
        message: 'request timed out',
      })
      if (acquired !== undefined) yield* dropConn(server, acquired.id, timeoutError)
      return yield* timeoutError
    }
    return outcome.success.value
  })

  const configure = Effect.fn('McpPool.configure')(function* (
    servers: ReadonlyArray<McpServerConfig>,
  ) {
    const wanted = new Map(servers.map(server => [server.id, server]))
    const closing: Array<Conn> = []
    for (const [id, entry] of entries) {
      if (!wanted.has(id)) {
        if (entry.state.conn !== undefined) closing.push(entry.state.conn.conn)
        entries.delete(id)
      }
    }
    for (const config of servers) {
      const existing = entries.get(config.id)
      if (existing !== undefined && configEqual(existing.config, config)) continue
      if (existing?.state.conn !== undefined) closing.push(existing.state.conn.conn)
      entries.set(config.id, yield* newEntry(config))
    }
    yield* Effect.forEach(closing, closeConn, { discard: true, concurrency: 'unbounded' })
  })

  const enabledIds = Effect.sync(() =>
    [...entries.values()].filter(entry => entry.config.enabled).map(entry => entry.config.id),
  )

  const anyEnabled = Effect.map(enabledIds, ids => ids.length > 0)

  const listResources = (server: string) =>
    request(server, REQUEST_TIMEOUT, client =>
      listAll(
        'McpPool.listResources',
        (cursor, signal) =>
          client.listResources(cursor === undefined ? undefined : { cursor }, { signal }),
        page => page.resources,
      ),
    )

  const listResourceTemplates = (server: string) =>
    request(server, REQUEST_TIMEOUT, client =>
      listAll(
        'McpPool.listResourceTemplates',
        (cursor, signal) =>
          client.listResourceTemplates(cursor === undefined ? undefined : { cursor }, { signal }),
        page => page.resourceTemplates,
      ),
    )

  const listPrompts = (server: string) =>
    request(server, REQUEST_TIMEOUT, client =>
      listAll(
        'McpPool.listPrompts',
        (cursor, signal) =>
          client.listPrompts(cursor === undefined ? undefined : { cursor }, { signal }),
        page => page.prompts,
      ),
    )

  const listTools = (server: string) =>
    request(server, REQUEST_TIMEOUT, client => listAllTools(client, 'McpPool.listTools'))

  const callTool = Effect.fn('McpPool.callTool')(function* (
    server: string,
    tool: string,
    args: Readonly<Record<string, unknown>>,
  ) {
    const outcome = yield* request(server, CALL_TIMEOUT, client =>
      sdkPromise('McpPool.callTool', signal =>
        client
          .callTool({ name: tool, arguments: { ...args } }, undefined, {
            signal,
            timeout: CALL_TIMEOUT + 1_000,
          })
          .then(result => CallToolResultSchema.parse(result)),
      ),
    )
    return outcome
  })

  const readResource = (server: string, uri: string) =>
    request(server, REQUEST_TIMEOUT, client =>
      sdkPromise('McpPool.readResource', signal => client.readResource({ uri }, { signal })),
    )

  const getPrompt = (server: string, name: string, args?: Readonly<Record<string, unknown>>) =>
    request(server, REQUEST_TIMEOUT, client =>
      sdkPromise('McpPool.getPrompt', signal =>
        client.request(
          {
            method: 'prompts/get',
            params: args === undefined ? { name } : { name, arguments: { ...args } },
          },
          GetPromptResultSchema,
          { signal },
        ),
      ),
    )

  const probe = (server: string) => Effect.ignore(peer(server))

  const probeEnabled = Effect.gen(function* () {
    const probing = [...entries.values()].filter(
      entry => entry.config.enabled && entry.state.conn === undefined && !entry.state.needsLogin,
    )
    yield* Effect.forEach(probing, entry => probe(entry.config.id), {
      discard: true,
      concurrency: 'unbounded',
    })
  })

  const authKind = (
    entry: Entry,
    snapshot: {
      readonly credentials: unknown | undefined
      readonly registration: unknown | undefined
    },
  ) => {
    if (
      entry.config.transport.type === 'http' &&
      Object.keys(entry.config.transport.headers).length > 0
    ) {
      return 'headers' as const
    }
    if (
      entry.state.needsLogin ||
      snapshot.registration !== undefined ||
      snapshot.credentials !== undefined
    ) {
      return 'oauth' as const
    }
    return 'none' as const
  }

  const baseStatus = (entry: Entry) => ({
    id: entry.config.id,
    transport: entry.config.transport.type,
    ...(entry.config.transport.type === 'stdio'
      ? { command: entry.config.transport.command, args: entry.config.transport.args }
      : { url: entry.config.transport.url }),
    enabled: entry.config.enabled,
  })

  const collectStatuses = Effect.fn('McpPool.collectStatuses')(function* (probeTools: boolean) {
    const operation = 'McpPool.serverStatuses'
    const statuses: Array<ServerStatus> = []
    for (const entry of entries.values()) {
      const snapshot = yield* store
        .getOAuth(entry.config.id)
        .pipe(Effect.mapError(storeError(operation)))
      const locked = yield* entry.lock.withPermitsIfAvailable(1)(
        Effect.gen(function* () {
          let status: ServerStatus['status'] =
            entry.state.conn !== undefined
              ? 'connected'
              : !entry.config.enabled
                ? 'disconnected'
                : entry.state.needsLogin
                  ? 'needs-login'
                  : entry.state.error !== undefined
                    ? 'error'
                    : 'idle'
          let toolCount = entry.state.toolCount
          const conn = entry.state.conn
          if (probeTools && conn !== undefined) {
            const outcome = yield* Effect.result(
              listAllTools(conn.conn.client, 'McpPool.statusTools').pipe(
                Effect.timeoutOption(STATUS_TIMEOUT),
              ),
            )
            if (Result.isSuccess(outcome) && Option.isSome(outcome.success)) {
              toolCount = outcome.success.value.length
              entry.state.toolCount = toolCount
            } else if (Result.isFailure(outcome)) {
              const error = outcome.failure
              if (shouldInvalidate(error)) {
                entry.state.conn = undefined
                yield* closeConn(conn.conn)
                entry.state.lastFailure = undefined
                entry.state.needsLogin = error.kind === 'unauthorized'
              }
              entry.state.error = error.message
              status = 'error'
            }
          }
          return {
            ...baseStatus(entry),
            auth: authKind(entry, snapshot),
            status,
            ...(entry.state.error === undefined ? {} : { error: entry.state.error }),
            ...(toolCount === undefined ? {} : { toolCount }),
          } satisfies ServerStatus
        }),
      )
      if (Option.isSome(locked)) statuses.push(locked.value)
      else {
        statuses.push({
          ...baseStatus(entry),
          auth: authKind(entry, snapshot),
          status: 'connecting',
        })
      }
    }
    return statuses
  })

  const describe = Effect.fn('McpPool.describe')(function* (
    allowed: (server: string) => boolean = () => true,
  ) {
    const ids = (yield* enabledIds).filter(allowed)
    const rows = yield* Effect.forEach(
      ids,
      id =>
        Effect.gen(function* () {
          const peerOutcome = yield* Effect.result(peer(id))
          if (Result.isFailure(peerOutcome)) {
            return { id, description: peerOutcome.failure.message } satisfies ServerDescription
          }
          const client = peerOutcome.success.conn.client
          const instructions = client.getInstructions()
          const version = client.getServerVersion()
          const named = instructions ?? version?.title ?? version?.name
          if (named !== undefined && named !== '') {
            return { id, description: named } satisfies ServerDescription
          }
          const toolsOutcome = yield* Effect.result(listTools(id))
          return {
            id,
            description: Result.isSuccess(toolsOutcome)
              ? `${toolsOutcome.success.length} tools`
              : `unavailable: ${toolsOutcome.failure.message}`,
          } satisfies ServerDescription
        }),
      { concurrency: 'unbounded' },
    )
    const byId = new Map(rows.map(row => [row.id, row]))
    return ids.flatMap(id => {
      const row = byId.get(id)
      return row === undefined ? [] : [row]
    })
  })

  const httpUrl = Effect.fn('McpPool.httpUrl')(function* (server: string) {
    const operation = 'McpPool.httpUrl'
    const entry = entries.get(server)
    if (entry === undefined) {
      return yield* new McpError({
        operation,
        kind: 'config',
        message: `no MCP server '${server}'`,
      })
    }
    if (entry.config.transport.type !== 'http') {
      return yield* new McpError({
        operation,
        kind: 'config',
        message: `MCP server '${server}' is not an HTTP server`,
      })
    }
    return { ...entry.config, transport: entry.config.transport }
  })

  const beginLogin = Effect.fn('McpPool.beginLogin')(function* (
    server: string,
    redirectUrl: string,
  ) {
    const operation = 'McpPool.beginLogin'
    const config = yield* httpUrl(server)
    const challenge = yield* challengeViaInitialize(config.transport.url)
    const provider = loginProvider({
      server,
      store,
      redirectUrl,
      interactive: true,
      persistRegistration: 'deferred',
      ...(challenge?.resourceMetadataUrl === undefined
        ? {}
        : { resourceMetadataUrl: challenge.resourceMetadataUrl }),
      ...(challenge?.scope === undefined ? {} : { scope: challenge.scope }),
    })
    const result = yield* Effect.tryPromise({
      try: () =>
        auth(provider, {
          serverUrl: config.transport.url,
          ...(challenge?.resourceMetadataUrl === undefined
            ? {}
            : { resourceMetadataUrl: new URL(challenge.resourceMetadataUrl) }),
          ...(challenge?.scope === undefined ? {} : { scope: challenge.scope }),
        }),
      catch: cause => mcpError(operation, 'oauth', cause),
    })
    const authorizationUrl = provider.authorizationUrl
    if (result !== 'REDIRECT' || authorizationUrl === undefined) {
      return yield* new McpError({
        operation,
        kind: 'oauth',
        message: 'OAuth server did not return an authorization URL',
      })
    }
    return authorizationUrl.href
  })

  const completeLogin = Effect.fn('McpPool.completeLogin')(function* (code: string, csrf: string) {
    const operation = 'McpPool.completeLogin'
    const row = yield* store.getOAuthState(csrf).pipe(Effect.mapError(storeError(operation)))
    if (row === undefined) {
      return yield* new McpError({
        operation,
        kind: 'oauth',
        message: 'unknown or expired OAuth state; start login again',
      })
    }
    const state = yield* decodeAuthorizationState(operation, row.state).pipe(
      Effect.mapError(error => new McpError({ operation, kind: 'oauth', message: error.message })),
    )
    if (state.clientInformation === undefined) {
      return yield* new McpError({
        operation,
        kind: 'oauth',
        message: 'OAuth registration was not saved; start login again',
      })
    }
    const config = yield* httpUrl(row.server)
    const provider = loginProvider({
      server: row.server,
      store,
      redirectUrl: state.redirectUrl,
      interactive: true,
      persistRegistration: 'deferred',
      initialClientInformation: state.clientInformation,
      initialCodeVerifier: state.codeVerifier,
      initialState: csrf,
      ...(state.resourceMetadataUrl === undefined
        ? {}
        : { resourceMetadataUrl: state.resourceMetadataUrl }),
      ...(state.scope === undefined ? {} : { scope: state.scope }),
    })
    const result = yield* Effect.tryPromise({
      try: () =>
        auth(provider, {
          serverUrl: config.transport.url,
          authorizationCode: code,
          ...(state.resourceMetadataUrl === undefined
            ? {}
            : { resourceMetadataUrl: new URL(state.resourceMetadataUrl) }),
          ...(state.scope === undefined ? {} : { scope: state.scope }),
        }),
      catch: cause => mcpError(operation, 'oauth', cause),
    })
    if (result !== 'AUTHORIZED') {
      return yield* new McpError({
        operation,
        kind: 'oauth',
        message: 'OAuth authorization did not complete',
      })
    }
    const registration = provider.clientInformationSnapshot
    if (registration === undefined) {
      return yield* new McpError({
        operation,
        kind: 'oauth',
        message: 'OAuth registration was not saved; start login again',
      })
    }
    yield* store
      .saveRegistration(row.server, oauthJsonValue(registration))
      .pipe(Effect.mapError(storeError(operation)))
    yield* store.deleteOAuthState(csrf).pipe(Effect.mapError(storeError(operation)))
    const entry = entries.get(row.server)
    if (entry !== undefined) {
      yield* entry.lock.withPermit(
        Effect.gen(function* () {
          const conn = entry.state.conn
          entry.state.conn = undefined
          if (conn !== undefined) yield* closeConn(conn.conn)
          entry.state.needsLogin = false
          entry.state.error = undefined
          entry.state.lastFailure = undefined
        }),
      )
    }
    return row.server
  })

  const shutdown = Effect.gen(function* () {
    const conns = [...entries.values()].flatMap(entry =>
      entry.state.conn === undefined ? [] : [entry.state.conn.conn],
    )
    yield* Effect.forEach(conns, closeConn, { discard: true, concurrency: 'unbounded' })
    entries.clear()
  })

  const tools = Effect.fn('McpPool.tools')(function* (server: string) {
    const available = yield* listTools(server)
    return available.map(tool => ({ name: tool.name, description: tool.description ?? '' }))
  })

  yield* configure(initialServers)
  yield* Effect.addFinalizer(() => shutdown)

  return {
    configure,
    anyEnabled,
    enabledIds,
    listTools,
    listResources,
    listResourceTemplates,
    listPrompts,
    readResource,
    getPrompt,
    callTool,
    tools,
    probe,
    probeEnabled,
    serverStatuses: collectStatuses(true),
    cachedServerStatuses: collectStatuses(false),
    describe,
    beginLogin,
    completeLogin,
    shutdown,
  }
})
