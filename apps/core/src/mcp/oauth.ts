import {
  type OAuthClientProvider,
  UnauthorizedError,
} from '@modelcontextprotocol/sdk/client/auth.js'
import {
  OAuthClientInformationFullSchema,
  OAuthClientInformationSchema,
  OAuthTokensSchema,
  type OAuthClientInformationMixed,
  type OAuthTokens,
} from '@modelcontextprotocol/sdk/shared/auth.js'
import { Clock, Effect, Schema } from 'effect'
import { SecureRandom } from 'effect/crypto'

import type { McpOAuthStoreService, McpStoreError } from './store.ts'

class OAuthStateError extends Schema.TaggedError<
  OAuthStateError,
  { readonly brand: unique symbol }
>()('OAuthStateError', {
  operation: Schema.String,
  message: Schema.String,
}) {}

const clientInformationWire = OAuthClientInformationFullSchema.or(OAuthClientInformationSchema)

export class OAuthLoginRequiredError extends Schema.TaggedError<
  OAuthLoginRequiredError,
  { readonly brand: unique symbol }
>()('OAuthLoginRequiredError', {
  message: Schema.String,
  authorizationUrl: Schema.URL,
}) {}

const isOAuthLoginRequiredError = Schema.is(OAuthLoginRequiredError)

export const isAuthorizationError = (cause: unknown) =>
  cause instanceof UnauthorizedError || isOAuthLoginRequiredError(cause)

interface MutableAuthorizationState {
  codeVerifier: string
  redirectUrl: string
  clientInformation?: OAuthClientInformationMixed
  resourceMetadataUrl?: string
  scope?: string
}

const authorizationStateWire = Schema.Struct({
  codeVerifier: Schema.String,
  redirectUrl: Schema.String,
  clientInformation: Schema.optionalKey(Schema.Json),
  resourceMetadataUrl: Schema.optionalKey(Schema.String),
  scope: Schema.optionalKey(Schema.String),
})

export const decodeAuthorizationState = Effect.fn('OAuth.decodeAuthorizationState')(function* (
  operation: string,
  value: Schema.Json,
) {
  const wire = yield* Schema.decodeUnknownEffect(authorizationStateWire)(value).pipe(
    Effect.mapError(
      error => new OAuthStateError({ operation, message: `invalid OAuth state: ${error.message}` }),
    ),
  )
  const clientInformation =
    wire.clientInformation === undefined
      ? undefined
      : yield* Effect.try({
          try: () => clientInformationWire.parse(wire.clientInformation),
          catch: cause =>
            new OAuthStateError({
              operation,
              message: `invalid OAuth client registration: ${cause instanceof Error ? cause.message : String(cause)}`,
            }),
        })
  const state: MutableAuthorizationState = {
    codeVerifier: wire.codeVerifier,
    redirectUrl: wire.redirectUrl,
  }
  if (clientInformation !== undefined) state.clientInformation = clientInformation
  if (wire.resourceMetadataUrl !== undefined) state.resourceMetadataUrl = wire.resourceMetadataUrl
  if (wire.scope !== undefined) state.scope = wire.scope
  return state
})

export interface OAuthProviderOptions {
  readonly server: string
  readonly store: McpOAuthStoreService
  readonly redirectUrl: string
  readonly interactive: boolean
  readonly persistRegistration: 'direct' | 'deferred'
  readonly initialClientInformation?: OAuthClientInformationMixed
  readonly initialCodeVerifier?: string
  readonly initialState?: string
  readonly resourceMetadataUrl?: string
  readonly scope?: string
}

const runStore = <A>(effect: Effect.Effect<A, McpStoreError>) => Effect.runPromise(effect)

const randomUuid = Effect.flatMap(SecureRandom.SecureRandom, random => random.uuidV4()).pipe(
  Effect.provide(SecureRandom.layerWebCrypto),
)

const currentEpochSeconds = Effect.map(Clock.currentTimeMillis, ms => Math.floor(ms / 1000))

const parseClientInformation = (value: Schema.Json) => clientInformationWire.parse(value)

const parseTokens = (value: Schema.Json) => OAuthTokensSchema.parse(value)

const decodeJsonValue = Schema.decodeUnknownSync(Schema.Json)

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- this is the JSON validation boundary for opaque SDK objects
export const oauthJsonValue = (value: unknown) => decodeJsonValue(value)

const fallbackRedirectUrl = 'http://127.0.0.1/api/mcp/callback'

const registrationRedirect = (registration: OAuthClientInformationMixed | undefined) => {
  if (registration !== undefined && 'redirect_uris' in registration) {
    const first = registration.redirect_uris[0]
    if (first !== undefined) return String(first)
  }
  return fallbackRedirectUrl
}

class SdkOAuthProvider implements OAuthClientProvider {
  private clientInformationValue: OAuthClientInformationMixed | undefined
  private codeVerifierValue: string | undefined
  private stateValue: string | undefined
  private authorizationUrlValue: URL | undefined
  private snapshotPromise:
    | Promise<{
        readonly credentials: Schema.Json | undefined
        readonly registration: Schema.Json | undefined
      }>
    | undefined

  private readonly options: OAuthProviderOptions

  constructor(options: OAuthProviderOptions) {
    this.options = options
    this.clientInformationValue = options.initialClientInformation
    this.codeVerifierValue = options.initialCodeVerifier
    this.stateValue = options.initialState
  }

  get redirectUrl() {
    return this.options.interactive
      ? this.options.redirectUrl
      : registrationRedirect(this.clientInformationValue)
  }

  get clientMetadata() {
    return {
      redirect_uris: [this.redirectUrl],
      client_name: 'Blob-1',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    }
  }

  get authorizationUrl() {
    return this.authorizationUrlValue
  }

  get clientInformationSnapshot() {
    return this.clientInformationValue
  }

  private snapshot() {
    this.snapshotPromise ??= runStore(this.options.store.getOAuth(this.options.server))
    return this.snapshotPromise
  }

  async state() {
    this.stateValue ??= await Effect.runPromise(randomUuid)
    return this.stateValue
  }

  async clientInformation() {
    if (this.clientInformationValue !== undefined) return this.clientInformationValue
    const snapshot = await this.snapshot()
    if (snapshot.registration === undefined) return undefined
    this.clientInformationValue = parseClientInformation(snapshot.registration)
    return this.clientInformationValue
  }

  async saveClientInformation(clientInformation: OAuthClientInformationMixed) {
    this.clientInformationValue = clientInformation
    if (this.options.persistRegistration === 'direct') {
      await runStore(
        this.options.store.saveRegistration(this.options.server, oauthJsonValue(clientInformation)),
      )
    }
  }

  async tokens() {
    const snapshot = await this.snapshot()
    if (snapshot.credentials === undefined) return undefined
    return parseTokens(snapshot.credentials)
  }

  async saveTokens(tokens: OAuthTokens) {
    await runStore(this.options.store.saveCredentials(this.options.server, oauthJsonValue(tokens)))
    this.snapshotPromise = undefined
  }

  async redirectToAuthorization(authorizationUrl: URL) {
    this.authorizationUrlValue = authorizationUrl
    if (!this.options.interactive) {
      throw new OAuthLoginRequiredError({
        message: 'requires OAuth login',
        authorizationUrl,
      })
    }
    const csrf = await this.state()
    const codeVerifier = this.codeVerifierValue
    if (codeVerifier === undefined) throw new Error('OAuth PKCE verifier was not saved')
    const state: MutableAuthorizationState = {
      codeVerifier,
      redirectUrl: this.options.redirectUrl,
    }
    if (this.clientInformationValue !== undefined)
      state.clientInformation = this.clientInformationValue
    if (this.options.resourceMetadataUrl !== undefined)
      state.resourceMetadataUrl = this.options.resourceMetadataUrl
    if (this.options.scope !== undefined) state.scope = this.options.scope
    const created = await Effect.runPromise(currentEpochSeconds)
    await runStore(
      this.options.store.saveOAuthState(this.options.server, csrf, oauthJsonValue(state), created),
    )
  }

  async saveCodeVerifier(codeVerifier: string) {
    this.codeVerifierValue = codeVerifier
  }

  async codeVerifier() {
    if (this.codeVerifierValue === undefined) throw new Error('OAuth PKCE verifier is missing')
    return this.codeVerifierValue
  }

  async invalidateCredentials(scope: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery') {
    if (scope === 'all' || scope === 'tokens') {
      await runStore(this.options.store.saveCredentials(this.options.server, undefined))
    }
    if (scope === 'all' || scope === 'client') {
      this.clientInformationValue = undefined
      await runStore(this.options.store.saveRegistration(this.options.server, undefined))
    }
    if (scope === 'all' || scope === 'verifier') this.codeVerifierValue = undefined
    this.snapshotPromise = undefined
  }
}

export const oauthProvider = (options: OAuthProviderOptions) => new SdkOAuthProvider(options)

export const loginProvider = (options: OAuthProviderOptions) => new SdkOAuthProvider(options)
