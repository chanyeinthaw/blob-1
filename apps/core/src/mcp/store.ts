import { Context, Effect, Schema } from 'effect'

export class McpStoreError extends Schema.TaggedError<
  McpStoreError,
  { readonly brand: unique symbol }
>()('McpStoreError', {
  operation: Schema.String,
  message: Schema.String,
}) {}

interface McpOAuthSnapshot {
  readonly credentials: Schema.Json | undefined
  readonly registration: Schema.Json | undefined
}

interface McpOAuthStateRow {
  readonly server: string
  readonly state: Schema.Json
}

export interface McpOAuthStoreService {
  readonly getOAuth: (server: string) => Effect.Effect<McpOAuthSnapshot, McpStoreError>
  readonly saveCredentials: (
    server: string,
    credentials: Schema.Json | undefined,
  ) => Effect.Effect<void, McpStoreError>
  readonly saveRegistration: (
    server: string,
    registration: Schema.Json | undefined,
  ) => Effect.Effect<void, McpStoreError>
  readonly getOAuthState: (
    csrf: string,
  ) => Effect.Effect<McpOAuthStateRow | undefined, McpStoreError>
  readonly saveOAuthState: (
    server: string,
    csrf: string,
    state: Schema.Json,
    created: number,
  ) => Effect.Effect<void, McpStoreError>
  readonly deleteOAuthState: (csrf: string) => Effect.Effect<void, McpStoreError>
}

export class McpOAuthStore extends Context.Service<McpOAuthStore, McpOAuthStoreService>()(
  '@blob-1/core/mcp/store/McpOAuthStore',
) {}
