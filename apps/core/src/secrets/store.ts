import { insertPendingEvent } from '../loops/PendingEvents.ts'
import { Clock, Context, Effect, Layer, Schema } from 'effect'
import { SqlClient } from 'effect/sql'

import type { SealError, UnsealError } from '../store/crypto.ts'
import { storeError, StoreError } from '../store/errors.ts'
import { Sealer } from '../store/Sealer.ts'
import { hashToken, newSecretToken, newShareHandle } from './tokens.ts'
import { MAX_LABEL_CHARS, REQUEST_TTL_SECS, SecretInputError } from './types.ts'
import type {
  CreatedShare,
  FulfilledSecretRequest,
  RequestLink,
  RevealedSecretShare,
  SecretInfo,
  SecretRequest,
  SecretShare,
} from './types.ts'

const validSecretName = (name: string) =>
  name.length > 0 && name.length <= 64 && !name.startsWith('.') && /^[A-Za-z0-9_.-]+$/.test(name)

const nowSeconds = Clock.currentTimeMillis.pipe(Effect.map(ms => Math.floor(ms / 1000)))

const inputError = (message: string) => new SecretInputError({ message })

const isStoreError = Schema.is(StoreError)

const asStoreError = (operation: string) => (cause: unknown) =>
  isStoreError(cause) ? cause : storeError(operation)(cause)

interface SecretRow {
  readonly name: string
  readonly created_at: number
  readonly updated_at: number
}

interface ValueRow {
  readonly value: string
}

interface PublicUrlRow {
  readonly url: string
}

interface RequestRow {
  readonly agent_id: string
  readonly name: string
  readonly plugin: string | null
  readonly label: string | null
  readonly expires_at: number
}

interface DeletedRequestRow {
  readonly agent_id: string
  readonly name: string
  readonly plugin: string | null
}

interface PluginAgentRow {
  readonly plugin: string
}

interface ShareRow {
  readonly agent_id: string
  readonly name: string
  readonly label: string | null
  readonly expires_at: number
}

interface ShareValueRow {
  readonly agent_id: string
  readonly name: string
  readonly value: string
}

interface ShareTokenRow {
  readonly token: string
}

interface RemovedSecretRow {
  readonly name: string
}

interface CreateSecretRequestInput {
  readonly agentId: string
  readonly name: string
  readonly label?: string | undefined
  readonly plugin?: string | undefined
}

interface CreateSecretShareInput {
  readonly agentId: string
  readonly name: string
  readonly label: string | undefined
  readonly value: string
  readonly ttlMinutes: number
}

export interface SecretsStoreService {
  readonly list: (agentId: string) => Effect.Effect<ReadonlyArray<SecretInfo>, StoreError>
  readonly value: (
    agentId: string,
    name: string,
  ) => Effect.Effect<string | undefined, StoreError | UnsealError>
  readonly set: (
    agentId: string,
    name: string,
    value: string,
  ) => Effect.Effect<void, StoreError | SealError>
  readonly remove: (agentId: string, name: string) => Effect.Effect<boolean, StoreError>
  readonly publicUrl: Effect.Effect<string | undefined, StoreError>
  readonly createRequest: (
    input: CreateSecretRequestInput,
  ) => Effect.Effect<RequestLink, StoreError | SecretInputError>
  readonly request: (tokenHash: Uint8Array) => Effect.Effect<SecretRequest | undefined, StoreError>
  readonly fulfillRequest: (
    tokenHash: Uint8Array,
    value: string,
  ) => Effect.Effect<FulfilledSecretRequest | undefined, StoreError | SealError>
  readonly createShare: (
    input: CreateSecretShareInput,
  ) => Effect.Effect<CreatedShare, StoreError | SealError>
  readonly shareToken: (id: string) => Effect.Effect<string | undefined, StoreError | UnsealError>
  readonly share: (tokenHash: Uint8Array) => Effect.Effect<SecretShare | undefined, StoreError>
  readonly revealShare: (
    tokenHash: Uint8Array,
  ) => Effect.Effect<RevealedSecretShare | undefined, StoreError | UnsealError>
}

export class SecretsStore extends Context.Service<SecretsStore, SecretsStoreService>()(
  '@blob-1/core/secrets/store/SecretsStore',
) {}

const validateRequestInput = (input: CreateSecretRequestInput) => {
  if (!validSecretName(input.name)) {
    return inputError(
      "name must be 1-64 of letters, digits, '_', '.' or '-', not starting with '.'",
    )
  }
  if (input.label !== undefined && [...input.label].length > MAX_LABEL_CHARS) {
    return inputError(`label must be at most ${MAX_LABEL_CHARS} characters`)
  }
  if (input.plugin !== undefined && input.plugin.trim() === '') {
    return inputError('plugin must not be empty')
  }
  return undefined
}

const makeSecretsStore = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const sealer = yield* Sealer

  const list = Effect.fn('SecretsStore.list')(function* (agentId: string) {
    const rows = yield* sql<SecretRow>`
      SELECT name, created_at, updated_at FROM secrets
      WHERE agent_id = ${agentId}
      ORDER BY name
    `.pipe(Effect.mapError(storeError('SecretsStore.list')))
    return rows.map(row => ({
      name: row.name,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }))
  })

  const value = Effect.fn('SecretsStore.value')(function* (agentId: string, name: string) {
    const rows = yield* sql<ValueRow>`
      SELECT value FROM secrets
      WHERE agent_id = ${agentId} AND name = ${name}
    `.pipe(Effect.mapError(storeError('SecretsStore.value')))
    const row = rows[0]
    if (row === undefined) return undefined
    return yield* sealer.unseal(row.value)
  })

  const set = Effect.fn('SecretsStore.set')(function* (
    agentId: string,
    name: string,
    plaintext: string,
  ) {
    const sealed = yield* sealer.seal(plaintext)
    const now = yield* nowSeconds
    yield* sql`
      INSERT INTO secrets (agent_id, name, value, created_at, updated_at)
      VALUES (${agentId}, ${name}, ${sealed}, ${now}, ${now})
      ON CONFLICT (agent_id, name) DO UPDATE SET
        value = excluded.value,
        updated_at = excluded.updated_at
    `.pipe(Effect.mapError(storeError('SecretsStore.set')))
  })

  const remove = Effect.fn('SecretsStore.remove')(function* (agentId: string, name: string) {
    const rows = yield* sql<RemovedSecretRow>`
      DELETE FROM secrets
      WHERE agent_id = ${agentId} AND name = ${name}
      RETURNING name
    `.pipe(Effect.mapError(storeError('SecretsStore.remove')))
    return rows.length > 0
  })

  const publicUrl = sql<PublicUrlRow>`SELECT url FROM public_url WHERE id = 1`.pipe(
    Effect.mapError(storeError('SecretsStore.publicUrl')),
    Effect.map(rows => rows[0]?.url),
  )

  const createRequest = Effect.fn('SecretsStore.createRequest')(function* (
    input: CreateSecretRequestInput,
  ) {
    const invalid = validateRequestInput(input)
    if (invalid !== undefined) return yield* invalid
    const baseUrl = yield* publicUrl
    if (baseUrl === undefined) {
      return yield* inputError(
        'public URL is not configured; start agent serve with --public-url to request secrets',
      )
    }

    const now = yield* nowSeconds
    const expiresAt = now + REQUEST_TTL_SECS
    const token = yield* newSecretToken()
    const tokenHash = yield* hashToken(token)
    const plugin = input.plugin?.trim()
    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          yield* sql`DELETE FROM secret_requests WHERE expires_at <= ${now}`
          if (plugin !== undefined) {
            const pluginAgents = yield* sql<PluginAgentRow>`
              SELECT plugin FROM plugin_agents
              WHERE plugin = ${plugin} AND agent_id = ${input.agentId}
            `
            if (pluginAgents.length === 0) {
              const cause = new Error(`no plugin '${plugin}' for agent '${input.agentId}'`)
              return yield* new StoreError({
                operation: 'SecretsStore.createRequest',
                message: cause.message,
                cause,
              })
            }
          }
          yield* sql`
            INSERT INTO secret_requests (agent_id, token_hash, name, plugin, label, expires_at, created_at)
            VALUES (
              ${input.agentId},
              ${tokenHash},
              ${input.name},
              ${plugin ?? null},
              ${input.label ?? null},
              ${expiresAt},
              ${now}
            )
          `
        }),
      )
      .pipe(Effect.mapError(asStoreError('SecretsStore.createRequest')))

    return {
      url: `${baseUrl.replace(/\/+$/, '')}/secret/${token}`,
      expiresAt,
    }
  })

  const request = Effect.fn('SecretsStore.request')(function* (tokenHash: Uint8Array) {
    const now = yield* nowSeconds
    const rows = yield* sql<RequestRow>`
      SELECT agent_id, name, plugin, label, expires_at FROM secret_requests
      WHERE token_hash = ${tokenHash} AND expires_at > ${now}
    `.pipe(Effect.mapError(storeError('SecretsStore.request')))
    const row = rows[0]
    if (row === undefined) return undefined
    return {
      agentId: row.agent_id,
      name: row.name,
      plugin: row.plugin ?? undefined,
      label: row.label ?? undefined,
      expiresAt: row.expires_at,
    }
  })

  const fulfillRequest = Effect.fn('SecretsStore.fulfillRequest')(function* (
    tokenHash: Uint8Array,
    plaintext: string,
  ) {
    const sealed = yield* sealer.seal(plaintext)
    const now = yield* nowSeconds
    return yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const rows = yield* sql<DeletedRequestRow>`
            DELETE FROM secret_requests WHERE token_hash = ${tokenHash} AND expires_at > ${now}
            RETURNING agent_id, name, plugin
          `
          const row = rows[0]
          if (row === undefined) return undefined
          const plugin = row.plugin ?? undefined
          if (plugin === undefined) {
            yield* sql`
              INSERT INTO secrets (agent_id, name, value, created_at, updated_at)
              VALUES (${row.agent_id}, ${row.name}, ${sealed}, ${now}, ${now})
              ON CONFLICT (agent_id, name) DO UPDATE SET
                value = excluded.value,
                updated_at = excluded.updated_at
            `
          } else {
            yield* sql`
              INSERT INTO plugin_secrets (plugin, agent_id, name, value, updated_at)
              VALUES (${plugin}, ${row.agent_id}, ${row.name}, ${sealed}, ${now})
              ON CONFLICT (plugin, agent_id, name) DO UPDATE SET
                value = excluded.value,
                updated_at = excluded.updated_at
            `
          }
          yield* insertPendingEvent(sql, {
            agentId: row.agent_id,
            source: 'secret',
            name: row.name,
            payload:
              plugin === undefined
                ? `The user provided secret "${row.name}". A task can read it with the secret tool.`
                : `The user provided secret "${row.name}" for plugin "${plugin}".`,
            createdAt: now,
          })
          return {
            agentId: row.agent_id,
            name: row.name,
            plugin,
          }
        }),
      )
      .pipe(Effect.mapError(asStoreError('SecretsStore.fulfillRequest')))
  })

  const createShare = Effect.fn('SecretsStore.createShare')(function* (
    input: CreateSecretShareInput,
  ) {
    const now = yield* nowSeconds
    const expiresAt = now + input.ttlMinutes * 60
    const id = yield* newShareHandle()
    const token = yield* newSecretToken()
    const tokenHash = yield* hashToken(token)
    const sealedValue = yield* sealer.seal(input.value)
    const sealedToken = yield* sealer.seal(token)
    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          yield* sql`DELETE FROM secret_shares WHERE expires_at <= ${now}`
          yield* sql`
            INSERT INTO secret_shares
              (agent_id, token_hash, id, token, name, label, value, expires_at, created_at)
            VALUES (
              ${input.agentId},
              ${tokenHash},
              ${id},
              ${sealedToken},
              ${input.name},
              ${input.label ?? null},
              ${sealedValue},
              ${expiresAt},
              ${now}
            )
          `
        }),
      )
      .pipe(Effect.mapError(asStoreError('SecretsStore.createShare')))
    return { id, expiresAt }
  })

  const shareToken = Effect.fn('SecretsStore.shareToken')(function* (id: string) {
    const now = yield* nowSeconds
    const rows = yield* sql<ShareTokenRow>`
      SELECT token FROM secret_shares
      WHERE id = ${id} AND expires_at > ${now}
    `.pipe(Effect.mapError(storeError('SecretsStore.shareToken')))
    const row = rows[0]
    if (row === undefined) return undefined
    return yield* sealer.unseal(row.token)
  })

  const share = Effect.fn('SecretsStore.share')(function* (tokenHash: Uint8Array) {
    const now = yield* nowSeconds
    const rows = yield* sql<ShareRow>`
      SELECT agent_id, name, label, expires_at FROM secret_shares
      WHERE token_hash = ${tokenHash} AND expires_at > ${now}
    `.pipe(Effect.mapError(storeError('SecretsStore.share')))
    const row = rows[0]
    if (row === undefined) return undefined
    return {
      agentId: row.agent_id,
      name: row.name,
      label: row.label ?? undefined,
      expiresAt: row.expires_at,
    }
  })

  const revealShare = Effect.fn('SecretsStore.revealShare')(function* (tokenHash: Uint8Array) {
    const now = yield* nowSeconds
    const row = yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const rows = yield* sql<ShareValueRow>`
            DELETE FROM secret_shares WHERE token_hash = ${tokenHash} AND expires_at > ${now}
            RETURNING agent_id, name, value
          `
          const deleted = rows[0]
          if (deleted === undefined) return undefined
          yield* insertPendingEvent(sql, {
            agentId: deleted.agent_id,
            source: 'secret-share',
            name: deleted.name,
            payload: `The link sharing "${deleted.name}" was opened and no longer works.`,
            createdAt: now,
          })
          return deleted
        }),
      )
      .pipe(Effect.mapError(asStoreError('SecretsStore.revealShare')))
    if (row === undefined) return undefined
    const plaintext = yield* sealer.unseal(row.value)
    return { agentId: row.agent_id, name: row.name, value: plaintext }
  })

  return SecretsStore.of({
    list,
    value,
    set,
    remove,
    publicUrl,
    createRequest,
    request,
    fulfillRequest,
    createShare,
    shareToken,
    share,
    revealShare,
  })
})

export const secretsStoreLayer = Layer.effect(SecretsStore, makeSecretsStore)
