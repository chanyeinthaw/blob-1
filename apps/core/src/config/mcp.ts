import { Effect, Schema } from 'effect'
import { SqlClient } from 'effect/sql'

import { McpPool, McpServerConfig, McpServerId, type ServerStatus } from '../mcp/index.ts'
import { loadMcpServers } from '../serve/mcp.ts'
import { storeError } from '../store/errors.ts'
import { Sealer } from '../store/Sealer.ts'
import { ToolError, type Tool, type ToolContext } from '../toolkit/Tool.ts'
import { asToolError, decodeToolArguments, requireWebOrigin } from './shared.ts'

const stringRecord = Schema.Record(Schema.String, Schema.String)

const McpInput = Schema.Struct({
  action: Schema.Literals([
    'list',
    'add',
    'remove',
    'enable',
    'disable',
    'disable_for_agent',
    'enable_for_agent',
    'login',
  ]),
  id: Schema.optionalKey(Schema.String),
  command: Schema.optionalKey(Schema.String),
  args: Schema.optionalKey(Schema.Array(Schema.String)),
  env: Schema.optionalKey(stringRecord),
  url: Schema.optionalKey(Schema.String),
  headers: Schema.optionalKey(stringRecord),
})

const decodeServerConfig = Schema.decodeUnknownEffect(McpServerConfig)
const encodeStringRecord = Schema.encodeEffect(Schema.fromJsonString(stringRecord))
const encodeArgsText = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(Schema.String)))

const isServerId = Schema.is(McpServerId)

interface ServerRow {
  readonly transport: 'stdio' | 'http'
}

const mutating = (action: string) => action !== 'list'

const requiredId = (value: string | undefined) => {
  if (value === undefined) {
    return Effect.fail(new ToolError({ message: 'id is required' }))
  }
  if (!isServerId(value)) {
    return Effect.fail(
      new ToolError({ message: 'Invalid id: use lowercase letters, digits and -' }),
    )
  }
  return Effect.succeed(value)
}

const detail = (status: ServerStatus) =>
  status.transport === 'stdio'
    ? [status.command ?? '', ...(status.args ?? [])].join(' ').trim()
    : (status.url ?? '')

const statusText = (status: ServerStatus) => {
  const tools = status.toolCount === undefined ? '' : ` tools=${status.toolCount}`
  const error = status.error === undefined ? '' : ` error=${status.error}`
  return `${status.id}${status.enabled ? '' : ' (disabled)'}\t${status.transport}\t${detail(status)}\t${status.auth}\t${status.status}${tools}${error}`
}

export const mcpConfigTool = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const sealer = yield* Sealer
  const pool = yield* McpPool

  const findServer = Effect.fn('McpTool.findServer')(function* (id: string) {
    const rows = yield* sql<ServerRow>`
      SELECT transport FROM mcp_servers
      WHERE id = ${id}
    `.pipe(Effect.mapError(storeError('McpTool.findServer')), Effect.mapError(asToolError))
    const row = rows[0]
    if (row === undefined) {
      return yield* new ToolError({ message: `no MCP server '${id}'` })
    }
    return row
  })

  const reconfigure = Effect.gen(function* () {
    const servers = yield* loadMcpServers.pipe(Effect.mapError(asToolError))
    yield* pool.configure(servers)
  }).pipe(Effect.provideService(SqlClient.SqlClient, sql), Effect.provideService(Sealer, sealer))

  const sealedRecord = Effect.fnUntraced(
    function* (value: Readonly<Record<string, string>>) {
      if (Object.keys(value).length === 0) return '{}'
      const plaintext = yield* encodeStringRecord({ ...value })
      return yield* sealer.seal(plaintext)
    },
    effect => effect.pipe(Effect.mapError(asToolError)),
  )

  const addServer = Effect.fn('McpTool.addServer')(function* (input: typeof McpInput.Type) {
    const id = yield* requiredId(input.id)
    const hasUrl = input.url !== undefined
    const hasCommand = input.command !== undefined && input.command !== ''
    if (hasUrl === hasCommand) {
      return yield* new ToolError({
        message: 'give either url or command, not both',
      })
    }

    const candidate =
      input.url !== undefined
        ? {
            id,
            enabled: true,
            transport: {
              type: 'http' as const,
              url: input.url,
              headers: input.headers ?? {},
            },
          }
        : {
            id,
            enabled: true,
            transport: {
              type: 'stdio' as const,
              command: input.command ?? '',
              args: input.args ?? [],
              env: input.env ?? {},
            },
          }
    const config = yield* decodeServerConfig(candidate).pipe(
      Effect.mapError(error => new ToolError({ message: error.message })),
    )
    const existing = yield* sql<{ readonly id: string }>`
      SELECT id FROM mcp_servers
      WHERE id = ${id}
    `.pipe(Effect.mapError(storeError('McpTool.addServer')), Effect.mapError(asToolError))
    if (existing.length !== 0) {
      return yield* new ToolError({ message: `MCP server '${id}' already exists` })
    }

    const transport = config.transport
    if (transport.type === 'stdio') {
      const env = yield* sealedRecord(transport.env)
      const encodedArgs = yield* encodeArgsText(transport.args).pipe(
        Effect.mapError(error => new ToolError({ message: error.message })),
      )
      yield* sql`
        INSERT INTO mcp_servers (id, transport, command, args, env, url, headers, enabled)
        VALUES (${config.id}, 'stdio', ${transport.command}, ${encodedArgs}, ${env}, NULL, '{}', 1)
      `.pipe(Effect.mapError(storeError('McpTool.addServer')), Effect.mapError(asToolError))
    } else {
      const headers = yield* sealedRecord(transport.headers)
      yield* sql`
        INSERT INTO mcp_servers (id, transport, command, args, env, url, headers, enabled)
        VALUES (${config.id}, 'http', NULL, '[]', '{}', ${transport.url}, ${headers}, 1)
      `.pipe(Effect.mapError(storeError('McpTool.addServer')), Effect.mapError(asToolError))
    }
    yield* reconfigure
    return `added ${id}`
  })

  const removeServer = Effect.fn('McpTool.removeServer')(function* (id: string) {
    const removed = yield* sql<{ readonly id: string }>`
      DELETE FROM mcp_servers
      WHERE id = ${id}
      RETURNING id
    `.pipe(Effect.mapError(storeError('McpTool.removeServer')), Effect.mapError(asToolError))
    if (removed.length === 0) {
      return yield* new ToolError({ message: `no MCP server '${id}'` })
    }
    yield* reconfigure
    return `removed ${id}`
  })

  const setEnabled = Effect.fn('McpTool.setEnabled')(function* (id: string, enabled: boolean) {
    yield* findServer(id)
    yield* sql`
      UPDATE mcp_servers SET enabled = ${enabled ? 1 : 0}
      WHERE id = ${id}
    `.pipe(Effect.mapError(storeError('McpTool.setEnabled')), Effect.mapError(asToolError))
    yield* reconfigure
    return `${enabled ? 'enabled' : 'disabled'} ${id}`
  })

  const setAgentDisabled = Effect.fn('McpTool.setAgentDisabled')(function* (
    agentId: string,
    id: string,
    disabled: boolean,
  ) {
    yield* findServer(id)
    if (disabled) {
      yield* sql`
        INSERT OR IGNORE INTO agent_mcp_disabled (agent_id, server_id)
        VALUES (${agentId}, ${id})
      `.pipe(Effect.mapError(storeError('McpTool.setAgentDisabled')), Effect.mapError(asToolError))
    } else {
      yield* sql`
        DELETE FROM agent_mcp_disabled
        WHERE agent_id = ${agentId} AND server_id = ${id}
      `.pipe(Effect.mapError(storeError('McpTool.setAgentDisabled')), Effect.mapError(asToolError))
    }
    yield* reconfigure
    return `${disabled ? 'disabled' : 'enabled'} ${id} for this agent`
  })

  const publicUrl = sql<{ readonly url: string }>`
    SELECT url FROM public_url
    WHERE id = 1
  `.pipe(
    Effect.map(rows => rows[0]?.url),
    Effect.mapError(storeError('McpTool.publicUrl')),
    Effect.mapError(asToolError),
  )

  const login = Effect.fn('McpTool.login')(function* (id: string) {
    const server = yield* findServer(id)
    if (server.transport !== 'http') {
      return yield* new ToolError({ message: `MCP server '${id}' is not an HTTP server` })
    }
    const base = (yield* publicUrl) ?? 'http://127.0.0.1:7878'
    const url = yield* pool
      .beginLogin(id, `${base.replace(/\/+$/, '')}/api/mcp/callback`)
      .pipe(Effect.mapError(asToolError))
    return `open this URL in a logged-in browser:\n${url}`
  })

  const list = pool.serverStatuses.pipe(
    Effect.mapError(asToolError),
    Effect.map(statuses =>
      statuses.length === 0 ? 'no MCP servers' : statuses.map(statusText).join('\n'),
    ),
  )

  const run = Effect.fn('McpTool.run')(function* (args: string, context: ToolContext) {
    const input = yield* decodeToolArguments('mcp', McpInput, args)
    if (mutating(input.action)) yield* requireWebOrigin('changing MCP servers', context)

    if (input.action === 'list') return { content: yield* list }
    const id = yield* requiredId(input.id)

    if (input.action === 'add') return { content: yield* addServer(input) }
    if (input.action === 'remove') return { content: yield* removeServer(id) }
    if (input.action === 'enable') return { content: yield* setEnabled(id, true) }
    if (input.action === 'disable') return { content: yield* setEnabled(id, false) }
    if (input.action === 'disable_for_agent') {
      return { content: yield* setAgentDisabled(context.agentId, id, true) }
    }
    if (input.action === 'enable_for_agent') {
      return { content: yield* setAgentDisabled(context.agentId, id, false) }
    }
    return { content: yield* login(id) }
  })

  return {
    spec: {
      name: 'mcp',
      description:
        'List, add, remove, enable or disable MCP servers, override them for this agent, or start OAuth login. Mutations are web-chat only; env and header values are never shown.',
      inputSchema:
        '{"type":"object","properties":{"action":{"type":"string","enum":["list","add","remove","enable","disable","disable_for_agent","enable_for_agent","login"],"description":"What to do"},"id":{"type":"string","description":"Server id: lowercase letters, digits and -"},"command":{"type":"string","description":"stdio command for add"},"args":{"type":"array","items":{"type":"string"},"description":"stdio command arguments for add"},"env":{"type":"object","additionalProperties":{"type":"string"},"description":"literal stdio environment values for add"},"url":{"type":"string","description":"Streamable HTTP URL for add"},"headers":{"type":"object","additionalProperties":{"type":"string"},"description":"literal HTTP header values for add; ${VAR} expands at connect time"}},"required":["action"]}',
    },
    scopes: ['task'],
    run,
  } satisfies Tool
})
