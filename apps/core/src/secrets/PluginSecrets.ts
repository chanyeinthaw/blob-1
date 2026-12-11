import { Clock, Context, Effect, Layer } from 'effect'
import { SqlClient } from 'effect/sql'

import type { SealError, UnsealError } from '../store/crypto.ts'
import { storeError, StoreError } from '../store/errors.ts'
import { Sealer } from '../store/Sealer.ts'

interface ValueRow {
  readonly value: string
}

interface NameRow {
  readonly name: string
}

interface PluginSecretsWriteOptions {
  readonly silent?: boolean
}

export interface PluginSecretsService {
  readonly get: (
    plugin: string,
    agentId: string,
    name: string,
  ) => Effect.Effect<string | undefined, StoreError | UnsealError>
  readonly set: (
    plugin: string,
    agentId: string,
    name: string,
    value: string,
    options?: PluginSecretsWriteOptions,
  ) => Effect.Effect<void, StoreError | SealError>
  readonly delete: (
    plugin: string,
    agentId: string,
    name: string,
    options?: PluginSecretsWriteOptions,
  ) => Effect.Effect<void, StoreError>
  readonly listNames: (
    plugin: string,
    agentId: string,
  ) => Effect.Effect<ReadonlyArray<string>, StoreError>
}

export class PluginSecrets extends Context.Service<PluginSecrets, PluginSecretsService>()(
  '@blob-1/core/secrets/PluginSecrets',
) {}

export interface PluginSecretsHookService {
  readonly onPluginSecretChanged: (plugin: string, agentId: string) => Effect.Effect<void>
}

export class PluginSecretsHook extends Context.Service<
  PluginSecretsHook,
  PluginSecretsHookService
>()('@blob-1/core/secrets/PluginSecrets/PluginSecretsHook') {}

const makePluginSecrets = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const sealer = yield* Sealer
  const hook = yield* PluginSecretsHook

  const get = Effect.fn('PluginSecrets.get')(function* (
    plugin: string,
    agentId: string,
    name: string,
  ) {
    const rows = yield* sql<ValueRow>`
      SELECT value FROM plugin_secrets
      WHERE plugin = ${plugin} AND agent_id = ${agentId} AND name = ${name}
    `.pipe(Effect.mapError(storeError('PluginSecrets.get')))
    const row = rows[0]
    if (row === undefined) return undefined
    return yield* sealer.unseal(row.value)
  })

  const set = Effect.fn('PluginSecrets.set')(function* (
    plugin: string,
    agentId: string,
    name: string,
    plaintext: string,
    options?: PluginSecretsWriteOptions,
  ) {
    const sealed = yield* sealer.seal(plaintext)
    const now = Math.floor((yield* Clock.currentTimeMillis) / 1000)
    yield* sql`
      INSERT INTO plugin_secrets (plugin, agent_id, name, value, updated_at)
      VALUES (${plugin}, ${agentId}, ${name}, ${sealed}, ${now})
      ON CONFLICT (plugin, agent_id, name) DO UPDATE SET
        value = excluded.value,
        updated_at = excluded.updated_at
    `.pipe(Effect.mapError(storeError('PluginSecrets.set')))
    if (options?.silent !== true) yield* hook.onPluginSecretChanged(plugin, agentId)
  })

  const deleteSecret = Effect.fn('PluginSecrets.delete')(function* (
    plugin: string,
    agentId: string,
    name: string,
    options?: PluginSecretsWriteOptions,
  ) {
    yield* sql`
      DELETE FROM plugin_secrets
      WHERE plugin = ${plugin} AND agent_id = ${agentId} AND name = ${name}
    `.pipe(Effect.mapError(storeError('PluginSecrets.delete')))
    if (options?.silent !== true) yield* hook.onPluginSecretChanged(plugin, agentId)
  })

  const listNames = Effect.fn('PluginSecrets.listNames')(function* (
    plugin: string,
    agentId: string,
  ) {
    const rows = yield* sql<NameRow>`
      SELECT name FROM plugin_secrets
      WHERE plugin = ${plugin} AND agent_id = ${agentId}
      ORDER BY name
    `.pipe(Effect.mapError(storeError('PluginSecrets.listNames')))
    return rows.map(row => row.name)
  })

  return PluginSecrets.of({ get, set, delete: deleteSecret, listNames })
})

export const pluginSecretsLayer = Layer.effect(PluginSecrets, makePluginSecrets)
