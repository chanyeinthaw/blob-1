import { Effect, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { Base64Url } from 'effect/encoding'
import {
  HttpClient,
  HttpClientRequest as Request,
  HttpClientResponse as Response,
  HttpServerResponse,
} from 'effect/http'
import { bytes, json } from '../shared/encoding.ts'
import { changed, now, problem } from '../shared/services.ts'
import { sha, token } from '../shared/crypto.ts'
import { Vault } from '../security/vault.ts'
const serverSchema = Schema.Struct({
  issuer: Schema.String,
  registration_endpoint: Schema.String,
  authorization_endpoint: Schema.String,
  token_endpoint: Schema.String,
})
const discovery = Response.schemaBodyJson(serverSchema)
const resource = Response.schemaBodyJson(
  Schema.Struct({
    authorization_servers: Schema.Array(Schema.String),
    resource: Schema.String,
    scopes_supported: Schema.optional(Schema.Array(Schema.String)),
  }),
)
const registeredClient = Response.schemaBodyJson(Schema.Struct({ client_id: Schema.String }))
const stateSchema = Schema.Struct({
  issuer: Schema.String,
  token_endpoint: Schema.String,
  client_id: Schema.String,
  redirect_uri: Schema.String,
  verifier: Schema.String,
  resource: Schema.String,
})
const stateDecoder = Schema.decodeUnknownEffect(Schema.fromJsonString(stateSchema))
const tokens = Schema.Struct({
  access_token: Schema.String,
  refresh_token: Schema.optional(Schema.String),
  expires_in: Schema.optional(Schema.Finite),
})
const tokenResponse = Response.schemaBodyJson(tokens)
const credentials = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      token_response: tokens,
      token_received_at: Schema.optional(Schema.NullOr(Schema.Finite)),
    }),
  ),
)
const registrationDecoder = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      clientId: Schema.String,
      redirectUri: Schema.String,
      clientSecret: Schema.optional(Schema.String),
      tokenEndpoint: Schema.optional(Schema.String),
      resource: Schema.optional(Schema.String),
      issuer: Schema.optional(Schema.String),
    }),
  ),
)
const fetchJson = Effect.fn('OAuth.fetchJson')(function* (url: string) {
  return yield* HttpClient.get(url).pipe(Effect.flatMap(Response.filterStatusOk))
})
const discover = Effect.fn('OAuth.discover')(function* (url: string) {
  const base = new URL(url)
  const path = base.pathname === '/' ? '' : base.pathname
  const challenge = yield* HttpClient.get(url, { headers: { accept: 'text/event-stream' } }).pipe(
    Effect.timeout('10 seconds'),
  )
  const metadata = challenge.headers['www-authenticate']?.match(/resource_metadata="([^"]+)"/)?.[1]
  const info = yield* fetchJson(
    metadata ?? base.origin + '/.well-known/oauth-protected-resource' + path,
  ).pipe(Effect.flatMap(resource))
  const issuer = info.authorization_servers[0]
  if (!issuer || !URL.canParse(issuer)) return yield* problem('No OAuth issuer')
  const auth = new URL(issuer)
  const server = yield* discovery(
    yield* fetchJson(
      auth.origin + '/.well-known/oauth-authorization-server' + auth.pathname.replace(/\/$/, ''),
    ),
  )
  if (server.issuer !== issuer) return yield* problem('OAuth issuer mismatch')
  return { server, info }
})
export const beginLogin = Effect.fn('OAuth.begin')(function* (id: string, redirect: string) {
  const sql = yield* SqlClient.SqlClient
  const [s] = yield* sql<{
    url: string
  }>`select url from mcp_servers where transport='http' and id=${id}`
  if (!s) return yield* problem('Unknown MCP HTTP server')
  const { server, info } = yield* discover(s.url)
  const request = yield* Request.bodyJson(Request.post(server.registration_endpoint), {
    client_name: 'Blob-1',
    redirect_uris: [redirect],
    token_endpoint_auth_method: 'none',
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
  })
  const client = yield* HttpClient.execute(request).pipe(
    Effect.flatMap(Response.filterStatusOk),
    Effect.flatMap(registeredClient),
  )
  const verifier = yield* token
  const state = yield* token
  const value = {
    issuer: server.issuer,
    token_endpoint: server.token_endpoint,
    client_id: client.client_id,
    resource: info.resource,
    redirect_uri: redirect,
    verifier,
  }
  const sealed = yield* (yield* Vault).seal(yield* json(value))
  yield* sql`insert into mcp_oauth_states values(${state},${id},${sealed},${yield* now})`
  const url = new URL(server.authorization_endpoint)
  const params = {
    state,
    response_type: 'code',
    redirect_uri: redirect,
    client_id: client.client_id,
    resource: info.resource,
    code_challenge_method: 'S256',
    code_challenge: Base64Url.encode(yield* sha(bytes(verifier))),
  }
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v)
  if (info.scopes_supported?.length) url.searchParams.set('scope', info.scopes_supported.join(' '))
  return HttpServerResponse.redirect(url.toString())
})
const exchange = Effect.fn('OAuth.exchange')(function* (
  id: string,
  state: typeof stateSchema.Type,
  params: Record<string, string>,
) {
  const sql = yield* SqlClient.SqlClient
  const vault = yield* Vault
  const req = Request.post(state.token_endpoint).pipe(
    Request.bodyUrlParams({ ...params, client_id: state.client_id, resource: state.resource }),
  )
  const t = yield* HttpClient.execute(req).pipe(
    Effect.flatMap(Response.filterStatusOk),
    Effect.flatMap(tokenResponse),
  )
  const sealed = yield* vault.seal(
    yield* json({
      client_id: state.client_id,
      token_response: {
        ...t,
        token_type: 'Bearer',
        refresh_token: t.refresh_token ?? params.refresh_token,
      },
      token_received_at: yield* now,
      issuer: state.issuer,
    }),
  )
  const registration = yield* vault.seal(
    yield* json({
      clientId: state.client_id,
      redirectUri: state.redirect_uri,
      tokenEndpoint: state.token_endpoint,
      resource: state.resource,
      issuer: state.issuer,
      clientSecret: params.client_secret,
    }),
  )
  yield* sql`insert or replace into mcp_tokens values(${id},${sealed},${registration})`
  yield* changed('mcp')
  return t.access_token
})
export const finishLogin = Effect.fn('OAuth.finish')(function* (query: URLSearchParams) {
  const sql = yield* SqlClient.SqlClient
  const code = query.get('code')
  if (!code) return yield* problem(query.get('error') ?? 'Missing OAuth code')
  const [row] = yield* sql<{
    server: string
    state: string
  }>`delete from mcp_oauth_states where csrf=${query.get('state')} and created>${(yield* now) - 600} returning server,state`
  if (!row) return yield* problem('Unknown or expired OAuth state')
  const state = yield* stateDecoder(yield* (yield* Vault).open(row.state))
  if (query.has('iss') && query.get('iss') !== state.issuer)
    return yield* problem('OAuth issuer mismatch')
  yield* exchange(row.server, state, {
    grant_type: 'authorization_code',
    code,
    code_verifier: state.verifier,
    redirect_uri: state.redirect_uri,
  })
  return row.server
})
export const accessToken = Effect.fn('OAuth.accessToken')(function* (
  id: string,
  stored: string | null,
) {
  if (!stored) return
  const vault = yield* Vault
  const value = yield* credentials(yield* vault.open(stored))
  const t = value.token_response
  if (
    !value.token_received_at ||
    !t.expires_in ||
    value.token_received_at + t.expires_in > (yield* now) + 30 ||
    !t.refresh_token
  )
    return t.access_token
  return yield* refreshToken(id, t.refresh_token)
})
const refreshToken = Effect.fn('OAuth.refresh')(function* (id: string, refresh: string) {
  const sql = yield* SqlClient.SqlClient
  const [row] = yield* sql<{
    registration: string
    url: string
  }>`select t.registration,s.url from mcp_tokens t join mcp_servers s on s.id=t.server where t.server=${id}`
  if (!row?.registration) return yield* problem('Sign in to MCP again')
  const saved = yield* registrationDecoder(yield* (yield* Vault).open(row.registration))
  const auth =
    saved.tokenEndpoint && saved.issuer && saved.resource
      ? {
          server: { issuer: saved.issuer, token_endpoint: saved.tokenEndpoint },
          info: { resource: saved.resource },
        }
      : yield* discover(row.url)
  const state = {
    issuer: auth.server.issuer,
    resource: auth.info.resource,
    token_endpoint: auth.server.token_endpoint,
    client_id: saved.clientId,
    redirect_uri: saved.redirectUri,
    verifier: '',
  }
  const params = { grant_type: 'refresh_token', refresh_token: refresh }
  return yield* exchange(
    id,
    state,
    saved.clientSecret ? { ...params, client_secret: saved.clientSecret } : params,
  )
})
