import type { AgentMcpState, McpServer, RequestPayload } from '@blob-1/contracts'
import { Effect, Schema } from 'effect'
import { SqlClient } from 'effect/sql'

import { McpServerConfig, McpServerId, type ServerStatus } from '../../mcp/index.ts'
import { loadMcpServers } from '../../serve/mcp.ts'
import { Sealer } from '../../store/Sealer.ts'
import { requireAgent, sqlite } from './data.ts'
import type { HandlerDeps } from './typesInternal.ts'

const stringRecord = Schema.Record(Schema.String, Schema.String)
const encodeStringRecord = Schema.encodeEffect(Schema.fromJsonString(stringRecord))
const encodeArgsText = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(Schema.String)))
const decodeServerConfig = Schema.decodeUnknownEffect(McpServerConfig)
const isServerId = Schema.is(McpServerId)

const serviceError = (error: { readonly message: string }) => error.message

const wireServer = (status: ServerStatus) => status satisfies McpServer

const mcpReply = Effect.fn('WebApi.mcpReply')(function* (deps: HandlerDeps) {
  const statuses = yield* deps.mcpPool.serverStatuses.pipe(Effect.mapError(serviceError))
  return statuses.map(wireServer)
})

const mcpCachedReply = Effect.fn('WebApi.mcpCachedReply')(function* (deps: HandlerDeps) {
  const statuses = yield* deps.mcpPool.cachedServerStatuses.pipe(Effect.mapError(serviceError))
  return statuses.map(wireServer)
})

interface ServerRow {
  readonly transport: 'stdio' | 'http'
}

const findServer = Effect.fn('WebApi.findMcpServer')(function* (deps: HandlerDeps, id: string) {
  const rows = yield* sqlite(deps.sql<ServerRow>`
    SELECT transport FROM mcp_servers WHERE id = ${id}
  `)
  const row = rows[0]
  if (row === undefined) return yield* Effect.fail(`no MCP server '${id}'`)
  return row
})

const validId = Effect.fn('WebApi.validMcpId')(function* (id: string) {
  if (!isServerId(id)) {
    return yield* Effect.fail('Invalid id: use lowercase letters, digits and -')
  }
  return id
})

const validHttpUrl = (value: string) => {
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

const configFromPayload = Effect.fn('WebApi.mcpConfigFromPayload')(function* (
  payload: RequestPayload<'mcp.add'>,
  enabled: boolean,
) {
  yield* validId(payload.id)
  if (payload.transport === 'stdio') {
    if (payload.command.trim() === '') return yield* Effect.fail('command is required')
    return yield* decodeServerConfig({
      id: payload.id,
      enabled,
      transport: {
        type: 'stdio',
        command: payload.command,
        args: payload.args ?? [],
        env: payload.env ?? {},
      },
    }).pipe(Effect.mapError(error => error.message))
  }
  if (!validHttpUrl(payload.url)) return yield* Effect.fail('url must be a valid http(s) URL')
  return yield* decodeServerConfig({
    id: payload.id,
    enabled,
    transport: { type: 'http', url: payload.url, headers: payload.headers ?? {} },
  }).pipe(Effect.mapError(error => error.message))
})

const sealedRecord = Effect.fn('WebApi.sealedMcpRecord')(function* (
  deps: HandlerDeps,
  value: Readonly<Record<string, string>>,
) {
  if (Object.keys(value).length === 0) return '{}'
  const plaintext = yield* encodeStringRecord({ ...value }).pipe(
    Effect.mapError(error => error.message),
  )
  return yield* deps.sealer.seal(plaintext).pipe(Effect.mapError(error => error.message))
})

const writeServer = Effect.fn('WebApi.writeMcpServer')(function* (
  deps: HandlerDeps,
  config: typeof McpServerConfig.Type,
  update: boolean,
) {
  const transport = config.transport
  const enabled = config.enabled ? 1 : 0
  if (transport.type === 'stdio') {
    const env = yield* sealedRecord(deps, transport.env)
    const args = yield* encodeArgsText([...transport.args]).pipe(
      Effect.mapError(error => error.message),
    )
    yield* sqlite(
      update
        ? deps.sql`
          UPDATE mcp_servers
          SET transport = 'stdio', command = ${transport.command}, args = ${args},
            env = ${env}, url = NULL, headers = '{}'
          WHERE id = ${config.id}
        `
        : deps.sql`
          INSERT INTO mcp_servers (id, transport, command, args, env, url, headers, enabled)
          VALUES (${config.id}, 'stdio', ${transport.command}, ${args}, ${env}, NULL, '{}', ${enabled})
        `,
    )
  } else {
    const headers = yield* sealedRecord(deps, transport.headers)
    yield* sqlite(
      update
        ? deps.sql`
          UPDATE mcp_servers
          SET transport = 'http', command = NULL, args = '[]', env = '{}',
            url = ${transport.url}, headers = ${headers}
          WHERE id = ${config.id}
        `
        : deps.sql`
          INSERT INTO mcp_servers (id, transport, command, args, env, url, headers, enabled)
          VALUES (${config.id}, 'http', NULL, '[]', '{}', ${transport.url}, ${headers}, ${enabled})
        `,
    )
  }
})

const reconfigure = Effect.fn('WebApi.reconfigureMcp')(function* (deps: HandlerDeps) {
  const servers = yield* loadMcpServers.pipe(
    Effect.provideService(SqlClient.SqlClient, deps.sql),
    Effect.provideService(Sealer, deps.sealer),
    Effect.mapError(serviceError),
  )
  yield* deps.mcpPool.configure(servers)
})

export const listMcp = (deps: HandlerDeps) =>
  Effect.fn('WebApi.listMcp')(function* () {
    yield* deps.mcpPool.probeEnabled
    return yield* mcpReply(deps)
  })

export const listMcpTools = (deps: HandlerDeps) =>
  Effect.fn('WebApi.listMcpTools')(function* (payload: { readonly id: string }) {
    yield* validId(payload.id)
    yield* findServer(deps, payload.id)
    const tools = yield* deps.mcpPool.tools(payload.id).pipe(Effect.mapError(serviceError))
    return { id: payload.id, tools: tools.map(tool => ({ ...tool })) }
  })

export const addMcp = (deps: HandlerDeps) =>
  Effect.fn('WebApi.addMcp')(function* (payload: RequestPayload<'mcp.add'>) {
    const existing = yield* sqlite(deps.sql<{ readonly id: string }>`
      SELECT id FROM mcp_servers WHERE id = ${payload.id}
    `)
    if (existing.length !== 0) {
      return yield* Effect.fail(`MCP server '${payload.id}' already exists`)
    }
    const config = yield* configFromPayload(payload, true)
    yield* writeServer(deps, config, false)
    yield* reconfigure(deps)
    return yield* mcpReply(deps)
  })

export const updateMcp = (deps: HandlerDeps) =>
  Effect.fn('WebApi.updateMcp')(function* (payload: RequestPayload<'mcp.update'>) {
    const existing = yield* sqlite(deps.sql<{ readonly enabled: number }>`
      SELECT enabled FROM mcp_servers WHERE id = ${payload.id}
    `)
    const row = existing[0]
    if (row === undefined) return yield* Effect.fail(`no MCP server '${payload.id}'`)
    const config = yield* configFromPayload(payload, row.enabled === 1)
    yield* writeServer(deps, config, true)
    yield* reconfigure(deps)
    return yield* mcpReply(deps)
  })

export const removeMcp = (deps: HandlerDeps) =>
  Effect.fn('WebApi.removeMcp')(function* (payload: RequestPayload<'mcp.remove'>) {
    const removed = yield* sqlite(deps.sql<{ readonly id: string }>`
      DELETE FROM mcp_servers WHERE id = ${payload.id} RETURNING id
    `)
    if (removed.length === 0) return yield* Effect.fail(`no MCP server '${payload.id}'`)
    yield* reconfigure(deps)
    return yield* mcpReply(deps)
  })

export const setMcpEnabled = (deps: HandlerDeps) =>
  Effect.fn('WebApi.setMcpEnabled')(function* (payload: RequestPayload<'mcp.setEnabled'>) {
    yield* validId(payload.id)
    yield* findServer(deps, payload.id)
    yield* sqlite(deps.sql`
      UPDATE mcp_servers SET enabled = ${payload.enabled ? 1 : 0}
      WHERE id = ${payload.id}
    `)
    yield* reconfigure(deps)
    return yield* mcpCachedReply(deps)
  })

export const loginMcp = (deps: HandlerDeps) =>
  Effect.fn('WebApi.loginMcp')(function* (payload: RequestPayload<'mcp.login'>) {
    yield* validId(payload.id)
    const server = yield* findServer(deps, payload.id)
    if (server.transport !== 'http') {
      return yield* Effect.fail(`MCP server '${payload.id}' is not an HTTP server`)
    }
    return { url: `/api/mcp/login?id=${encodeURIComponent(payload.id)}` }
  })

interface AgentMcpRow {
  readonly id: string
  readonly enabled: number
  readonly disabled: number | null
}

const agentMcpReply = Effect.fn('WebApi.agentMcpReply')(function* (
  deps: HandlerDeps,
  agentId: string,
) {
  const rows = yield* sqlite(deps.sql<AgentMcpRow>`
    SELECT mcp_servers.id, mcp_servers.enabled, agent_mcp_disabled.server_id AS disabled
    FROM mcp_servers
    LEFT JOIN agent_mcp_disabled
      ON agent_mcp_disabled.server_id = mcp_servers.id
      AND agent_mcp_disabled.agent_id = ${agentId}
    ORDER BY mcp_servers.id
  `)
  return {
    servers: rows.map(row => ({
      id: row.id,
      enabledGlobal: row.enabled === 1,
      enabledForAgent: row.enabled === 1 && row.disabled === null,
    })),
  } satisfies AgentMcpState
})

export const getAgentMcp = (deps: HandlerDeps) =>
  Effect.fn('WebApi.getAgentMcp')(function* (payload: RequestPayload<'agents.mcp.get'>) {
    yield* requireAgent(deps.sql, payload.agentId)
    return yield* agentMcpReply(deps, payload.agentId)
  })

export const setAgentMcpEnabled = (deps: HandlerDeps) =>
  Effect.fn('WebApi.setAgentMcpEnabled')(function* (
    payload: RequestPayload<'agents.mcp.setEnabled'>,
  ) {
    yield* requireAgent(deps.sql, payload.agentId)
    yield* validId(payload.id)
    yield* findServer(deps, payload.id)
    yield* sqlite(
      payload.enabled
        ? deps.sql`
          DELETE FROM agent_mcp_disabled
          WHERE agent_id = ${payload.agentId} AND server_id = ${payload.id}
        `
        : deps.sql`
          INSERT OR IGNORE INTO agent_mcp_disabled (agent_id, server_id)
          VALUES (${payload.agentId}, ${payload.id})
        `,
    )
    return yield* agentMcpReply(deps, payload.agentId)
  })

export const mcpHandlers = (deps: HandlerDeps) => ({
  'mcp.list': listMcp(deps),
  'mcp.tools': listMcpTools(deps),
  'mcp.add': addMcp(deps),
  'mcp.update': updateMcp(deps),
  'mcp.remove': removeMcp(deps),
  'mcp.setEnabled': setMcpEnabled(deps),
  'mcp.login': loginMcp(deps),
  'agents.mcp.get': getAgentMcp(deps),
  'agents.mcp.setEnabled': setAgentMcpEnabled(deps),
})
