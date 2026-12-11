import { Context, Effect, Layer } from 'effect'
import { SqlClient } from 'effect/sql'

import { storeError, type StoreError } from '../store/errors.ts'

interface PluginVersionInfo {
  readonly version: number
  readonly hash: string
  readonly createdAt: number
  readonly ui: boolean
}

interface PluginAgentInfo {
  readonly agentId: string
  readonly enabled: boolean
}

export interface PluginInfo {
  readonly name: string
  readonly currentVersion: number
  readonly createdAt: number
  readonly versions: ReadonlyArray<PluginVersionInfo>
  readonly agents: ReadonlyArray<PluginAgentInfo>
}

export interface StoredPluginVersion extends Omit<PluginVersionInfo, 'ui'> {
  readonly plugin: string
  readonly manifest: string
  readonly source: Uint8Array
  readonly bundle: Uint8Array
  readonly ui: Uint8Array | null
}

interface NewPluginVersion {
  readonly plugin: string
  readonly hash: string
  readonly manifest: string
  readonly source: Uint8Array
  readonly bundle: Uint8Array
  readonly ui: Uint8Array | null
  readonly createdAt: number
}

export interface PluginStoreService {
  readonly insertVersion: (
    input: NewPluginVersion,
    enableForAgent?: string,
  ) => Effect.Effect<number, StoreError>
  readonly plugin: (name: string) => Effect.Effect<PluginInfo | undefined, StoreError>
  readonly list: Effect.Effect<ReadonlyArray<PluginInfo>, StoreError>
  readonly version: (
    name: string,
    version?: number,
  ) => Effect.Effect<StoredPluginVersion | undefined, StoreError>
  readonly versions: (name: string) => Effect.Effect<ReadonlyArray<StoredPluginVersion>, StoreError>
  readonly ensureAgent: (name: string, agentId: string) => Effect.Effect<void, StoreError>
  readonly setEnabled: (
    name: string,
    agentId: string,
    enabled: boolean,
  ) => Effect.Effect<boolean, StoreError>
  readonly enabledAgents: (
    name?: string,
  ) => Effect.Effect<ReadonlyArray<PluginAgentInfo & { readonly plugin: string }>, StoreError>
  readonly setCurrentVersion: (name: string, version: number) => Effect.Effect<void, StoreError>
  readonly remove: (name: string) => Effect.Effect<boolean, StoreError>
}

export class PluginStore extends Context.Service<PluginStore, PluginStoreService>()(
  '@blob-1/core/plugins/PluginStore',
) {}

interface PluginRow {
  readonly name: string
  readonly current_version: number
  readonly created_at: number
}

interface VersionRow {
  readonly plugin: string
  readonly version: number
  readonly hash: string
  readonly manifest: string
  readonly source: Uint8Array
  readonly bundle: Uint8Array
  readonly ui: Uint8Array | null
  readonly created_at: number
}

interface AgentRow {
  readonly plugin: string
  readonly agent_id: string
  readonly enabled: number
}

interface MaxVersionRow {
  readonly next: number
}

const storedVersion = (row: VersionRow) => ({
  plugin: row.plugin,
  version: row.version,
  hash: row.hash,
  createdAt: row.created_at,
  manifest: row.manifest,
  source: row.source,
  bundle: row.bundle,
  ui: row.ui,
})

const makePluginStore = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient

  const versions = Effect.fn('PluginStore.versions')(function* (name: string) {
    const rows = yield* sql<VersionRow>`
      SELECT plugin, version, hash, manifest, source, bundle, ui, created_at
      FROM plugin_versions
      WHERE plugin = ${name}
      ORDER BY version
    `.pipe(Effect.mapError(storeError('PluginStore.versions')))
    return rows.map(storedVersion)
  })

  const agents = Effect.fn('PluginStore.agents')(function* (name: string) {
    const rows = yield* sql<AgentRow>`
      SELECT plugin, agent_id, enabled
      FROM plugin_agents
      WHERE plugin = ${name}
      ORDER BY agent_id
    `.pipe(Effect.mapError(storeError('PluginStore.agents')))
    return rows
  })

  const plugin = Effect.fn('PluginStore.plugin')(function* (name: string) {
    const rows = yield* sql<PluginRow>`
      SELECT name, current_version, created_at
      FROM plugins
      WHERE name = ${name}
    `.pipe(Effect.mapError(storeError('PluginStore.plugin')))
    const row = rows[0]
    if (row === undefined) return undefined
    const versionRows = yield* versions(name)
    const agentRows = yield* agents(name)
    return {
      name: row.name,
      currentVersion: row.current_version,
      createdAt: row.created_at,
      versions: versionRows.map(versionRow => ({
        version: versionRow.version,
        hash: versionRow.hash,
        createdAt: versionRow.createdAt,
        ui: versionRow.ui !== null,
      })),
      agents: agentRows.map(agent => ({ agentId: agent.agent_id, enabled: agent.enabled === 1 })),
    }
  })

  const insertVersion = Effect.fn('PluginStore.insertVersion')(function* (
    input: NewPluginVersion,
    enableForAgent?: string,
  ) {
    return yield* sql
      .withTransaction(
        Effect.gen(function* () {
          yield* sql`
            INSERT OR IGNORE INTO plugins (name, current_version, created_at)
            VALUES (${input.plugin}, 0, ${input.createdAt})
          `
          const rows = yield* sql<MaxVersionRow>`
            SELECT COALESCE(MAX(version), 0) + 1 AS next
            FROM plugin_versions
            WHERE plugin = ${input.plugin}
          `
          const next = rows[0]?.next ?? 1
          yield* sql`
            INSERT INTO plugin_versions (plugin, version, hash, manifest, source, bundle, ui, created_at)
            VALUES (
              ${input.plugin},
              ${next},
              ${input.hash},
              ${input.manifest},
              ${input.source},
              ${input.bundle},
              ${input.ui},
              ${input.createdAt}
            )
          `
          yield* sql`
            UPDATE plugins
            SET current_version = ${next}
            WHERE name = ${input.plugin}
          `
          if (enableForAgent !== undefined) {
            yield* sql`
              INSERT INTO plugin_agents (plugin, agent_id, enabled)
              VALUES (${input.plugin}, ${enableForAgent}, 1)
              ON CONFLICT (plugin, agent_id) DO UPDATE SET enabled = 1
            `
          }
          return next
        }),
      )
      .pipe(Effect.mapError(storeError('PluginStore.insertVersion')))
  })

  const list = Effect.gen(function* () {
    const rows = yield* sql<PluginRow>`
      SELECT name, current_version, created_at
      FROM plugins
      ORDER BY name
    `.pipe(Effect.mapError(storeError('PluginStore.list')))
    const output: Array<PluginInfo> = []
    for (const row of rows) {
      const info = yield* plugin(row.name)
      if (info !== undefined) output.push(info)
    }
    return output
  })

  const version = Effect.fn('PluginStore.version')(function* (name: string, requested?: number) {
    const rows = yield* (
      requested === undefined
        ? sql<VersionRow>`
        SELECT plugin_versions.*
        FROM plugin_versions
        JOIN plugins ON plugins.name = plugin_versions.plugin
          AND plugins.current_version = plugin_versions.version
        WHERE plugin_versions.plugin = ${name}
      `
        : sql<VersionRow>`
        SELECT plugin, version, hash, manifest, source, bundle, ui, created_at
        FROM plugin_versions
        WHERE plugin = ${name} AND version = ${requested}
      `
    ).pipe(Effect.mapError(storeError('PluginStore.version')))
    const row = rows[0]
    return row === undefined ? undefined : storedVersion(row)
  })

  const ensureAgent = Effect.fn('PluginStore.ensureAgent')(function* (
    name: string,
    agentId: string,
  ) {
    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          yield* sql`
            INSERT OR IGNORE INTO plugins (name, current_version, created_at)
            VALUES (${name}, 0, unixepoch())
          `
          yield* sql`
            INSERT INTO plugin_agents (plugin, agent_id, enabled)
            VALUES (${name}, ${agentId}, 0)
            ON CONFLICT (plugin, agent_id) DO NOTHING
          `
        }),
      )
      .pipe(Effect.mapError(storeError('PluginStore.ensureAgent')))
  })

  const setEnabled = Effect.fn('PluginStore.setEnabled')(function* (
    name: string,
    agentId: string,
    enabled: boolean,
  ) {
    yield* sql
      .withTransaction(sql`
        INSERT INTO plugin_agents (plugin, agent_id, enabled)
        VALUES (${name}, ${agentId}, ${enabled ? 1 : 0})
        ON CONFLICT (plugin, agent_id) DO UPDATE SET enabled = excluded.enabled
      `)
      .pipe(Effect.mapError(storeError('PluginStore.setEnabled')))
    return true
  })

  const enabledAgents = Effect.fn('PluginStore.enabledAgents')(function* (name?: string) {
    const rows = yield* (
      name === undefined
        ? sql<AgentRow>`
        SELECT plugin, agent_id, enabled
        FROM plugin_agents
        WHERE enabled = 1
        ORDER BY plugin, agent_id
      `
        : sql<AgentRow>`
        SELECT plugin, agent_id, enabled
        FROM plugin_agents
        WHERE enabled = 1 AND plugin = ${name}
        ORDER BY agent_id
      `
    ).pipe(Effect.mapError(storeError('PluginStore.enabledAgents')))
    return rows.map(row => ({
      plugin: row.plugin,
      agentId: row.agent_id,
      enabled: row.enabled === 1,
    }))
  })

  const setCurrentVersion = Effect.fn('PluginStore.setCurrentVersion')(function* (
    name: string,
    target: number,
  ) {
    yield* sql
      .withTransaction(sql`
        UPDATE plugins
        SET current_version = ${target}
        WHERE name = ${name}
      `)
      .pipe(Effect.mapError(storeError('PluginStore.setCurrentVersion')))
  })

  const remove = Effect.fn('PluginStore.remove')(function* (name: string) {
    const rows = yield* sql`
      DELETE FROM plugins
      WHERE name = ${name}
      RETURNING name
    `.pipe(Effect.mapError(storeError('PluginStore.remove')))
    return rows.length > 0
  })

  return PluginStore.of({
    insertVersion,
    plugin,
    list,
    version,
    versions,
    ensureAgent,
    setEnabled,
    enabledAgents,
    setCurrentVersion,
    remove,
  })
})

export const pluginStoreLayer = Layer.effect(PluginStore, makePluginStore)
