import { Effect, Layer, Schema } from 'effect'
import { HttpRouter, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { SqlClient } from 'effect/sql'

import { Access } from '../access/Access.ts'
import { McpPool } from '../mcp/pool.ts'
import { McpOAuthStore, McpStoreError } from '../mcp/store.ts'
import type { McpServerConfig } from '../mcp/types.ts'
import { Sealer } from '../store/Sealer.ts'

const jsonRecord = Schema.Record(Schema.String, Schema.String)
const decodeRecordText = Schema.decodeEffect(Schema.fromJsonString(jsonRecord))
const decodeArgsText = Schema.decodeEffect(Schema.fromJsonString(Schema.Array(Schema.String)))
const decodeJsonText = Schema.decodeEffect(Schema.fromJsonString(Schema.Json))
const encodeJsonText = Schema.encodeEffect(Schema.fromJsonString(Schema.Json))

const failure = (operation: string) => (cause: unknown) =>
  new McpStoreError({
    operation,
    message: cause instanceof Error ? cause.message : String(cause),
  })

interface ServerRow {
  readonly id: string
  readonly transport: 'stdio' | 'http'
  readonly command: string | null
  readonly args: string
  readonly env: string
  readonly url: string | null
  readonly headers: string
  readonly enabled: number
}

interface TokenRow {
  readonly credentials: string | null
  readonly registration: string | null
}

interface OAuthStateRow {
  readonly server: string
  readonly state: string
}

const unsealedText = (value: string | null) =>
  value === null || value === '{}'
    ? Effect.undefined
    : Effect.flatMap(Sealer, sealer => sealer.unseal(value))

const recordValue = (plaintext: string | undefined) => decodeRecordText(plaintext ?? '{}')

export const loadMcpServers = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const rows = yield* sql<ServerRow>`
    SELECT id, transport, command, args, env, url, headers, enabled
    FROM mcp_servers ORDER BY id
  `
  const servers: Array<McpServerConfig> = []
  for (const row of rows) {
    if (row.transport === 'stdio') {
      const args = yield* decodeArgsText(row.args)
      const envPlaintext = yield* unsealedText(row.env)
      const env = yield* recordValue(envPlaintext)
      servers.push({
        id: row.id,
        enabled: row.enabled === 1,
        transport: { type: 'stdio', command: row.command ?? '', args, env },
      })
    } else {
      const headersPlaintext = yield* unsealedText(row.headers)
      const headers = yield* recordValue(headersPlaintext)
      servers.push({
        id: row.id,
        enabled: row.enabled === 1,
        transport: { type: 'http', url: row.url ?? '', headers },
      })
    }
  }
  return servers
}).pipe(Effect.mapError(failure('ServeMcp.load')), Effect.withSpan('ServeMcp.loadMcpServers'))


const requestOrigin = (request: HttpServerRequest.HttpServerRequest, publicUrl: URL | undefined) => {
  if (publicUrl !== undefined) return publicUrl.toString().replace(/\/+$/, '')
  const host = request.headers.host
  if (host === undefined || host === '') return undefined
  const scheme = request.headers['x-forwarded-proto'] ?? 'http'
  return `${scheme}://${host}`
}

export const mcpLoginRoute = (publicUrl: URL | undefined) =>
  HttpRouter.route(
    'GET',
    '/api/mcp/login',
    Effect.gen(function* () {
      const access = yield* Access
      const request = yield* HttpServerRequest.HttpServerRequest
      const authenticated = yield* access.authenticate(request.headers.cookie)
      if (authenticated === undefined) return HttpServerResponse.empty({ status: 401 })
      const url = new URL(request.url, 'http://localhost')
      const id = url.searchParams.get('id')
      if (id === null) return HttpServerResponse.text('missing ?id=', { status: 400 })
      const origin = requestOrigin(request, publicUrl)
      if (origin === undefined) {
        return HttpServerResponse.text('missing Host header', { status: 400 })
      }
      const pool = yield* McpPool
      const authorizationUrl = yield* pool.beginLogin(id, `${origin}/api/mcp/callback`)
      return HttpServerResponse.empty({
        status: 303,
        headers: { location: authorizationUrl },
      })
    }).pipe(
      Effect.catchTags({
        AccessError: () => Effect.succeed(HttpServerResponse.empty({ status: 500 })),
        McpError: error => Effect.succeed(HttpServerResponse.text(error.message, { status: 400 })),
      }),
    ),
  )


export const mcpCallbackRoute = HttpRouter.route(
  'GET',
  '/api/mcp/callback',
  Effect.gen(function* () {
    const access = yield* Access
    const request = yield* HttpServerRequest.HttpServerRequest
    const authenticated = yield* access.authenticate(request.headers.cookie)
    if (authenticated === undefined) return HttpServerResponse.empty({ status: 401 })

    const url = new URL(request.url, 'http://localhost')
    const code = url.searchParams.get('code')
    const state = url.searchParams.get('state')
    if (code === null || state === null) {
      return HttpServerResponse.text('missing ?code= or ?state=', { status: 400 })
    }

    const pool = yield* McpPool
    yield* pool.completeLogin(code, state, url.searchParams.get('iss') ?? undefined)
    return HttpServerResponse.empty({ status: 303, headers: { location: '/' } })
  }).pipe(
    Effect.catchTags({
      AccessError: () => Effect.succeed(HttpServerResponse.empty({ status: 500 })),
      McpError: error => Effect.succeed(HttpServerResponse.text(error.message, { status: 400 })),
    }),
  ),
)

export const mcpOAuthStoreLayer = Layer.effect(
  McpOAuthStore,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const sealer = yield* Sealer

    const sealJson = Effect.fn('McpOAuthStore.sealJson')(function* (
      value: Schema.Json | undefined,
    ) {
      if (value === undefined) return null
      const plaintext = yield* encodeJsonText(value)
      return yield* sealer.seal(plaintext)
    })

    const unsealJsonText = Effect.fn('McpOAuthStore.unsealJsonText')(function* (
      value: string | null,
    ) {
      if (value === null || value === '{}') return undefined
      const plaintext = yield* sealer.unseal(value)
      return yield* decodeJsonText(plaintext)
    })

    return McpOAuthStore.of({
      getOAuth: Effect.fn('McpOAuthStore.getOAuth')(
        function* (server) {
          const rows = yield* sql<TokenRow>`
            SELECT credentials, registration FROM mcp_tokens
            WHERE server = ${server}
          `
          const row = rows[0]
          if (row === undefined) return { credentials: undefined, registration: undefined }
          const credentials = yield* unsealJsonText(row.credentials)
          const registration = yield* unsealJsonText(row.registration)
          return { credentials, registration }
        },
        effect => effect.pipe(Effect.mapError(failure('McpOAuthStore.getOAuth'))),
      ),
      saveCredentials: Effect.fn('McpOAuthStore.saveCredentials')(
        function* (server, credentials) {
          const sealed = yield* sealJson(credentials)
          yield* sql`
            INSERT INTO mcp_tokens (server, credentials) VALUES (${server}, ${sealed})
            ON CONFLICT (server) DO UPDATE SET credentials = excluded.credentials
          `
        },
        effect => effect.pipe(Effect.mapError(failure('McpOAuthStore.saveCredentials'))),
      ),
      saveRegistration: Effect.fn('McpOAuthStore.saveRegistration')(
        function* (server, registration) {
          const sealed = yield* sealJson(registration)
          yield* sql`
            INSERT INTO mcp_tokens (server, registration) VALUES (${server}, ${sealed})
            ON CONFLICT (server) DO UPDATE SET registration = excluded.registration
          `
        },
        effect => effect.pipe(Effect.mapError(failure('McpOAuthStore.saveRegistration'))),
      ),
      getOAuthState: Effect.fn('McpOAuthStore.getOAuthState')(
        function* (csrf) {
          const rows = yield* sql<OAuthStateRow>`
            SELECT server, state FROM mcp_oauth_states
            WHERE csrf = ${csrf}
          `
          const row = rows[0]
          if (row === undefined) return undefined
          const state = yield* decodeJsonText(row.state)
          return { server: row.server, state }
        },
        effect => effect.pipe(Effect.mapError(failure('McpOAuthStore.getOAuthState'))),
      ),
      saveOAuthState: Effect.fn('McpOAuthStore.saveOAuthState')(
        function* (server, csrf, state, created) {
          const text = yield* encodeJsonText(state)
          yield* sql`
            INSERT INTO mcp_oauth_states (csrf, server, state, created)
            VALUES (${csrf}, ${server}, ${text}, ${created})
            ON CONFLICT (csrf) DO UPDATE SET
              server = excluded.server,
              state = excluded.state,
              created = excluded.created
          `
        },
        effect => effect.pipe(Effect.mapError(failure('McpOAuthStore.saveOAuthState'))),
      ),
      deleteOAuthState: Effect.fn('McpOAuthStore.deleteOAuthState')(
        function* (csrf) {
          yield* sql`
            DELETE FROM mcp_oauth_states
            WHERE csrf = ${csrf}
          `
        },
        effect => effect.pipe(Effect.mapError(failure('McpOAuthStore.deleteOAuthState'))),
      ),
    })
  }),
)
