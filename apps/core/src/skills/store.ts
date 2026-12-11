import { Context, Effect, Layer } from 'effect'
import { SqlClient } from 'effect/sql'

import {
  invalidSkill,
  parseSkillMode,
  skillError,
  type SkillError,
  type SkillFile,
  type SkillInfo,
  type SkillMode,
} from './types.ts'

interface SkillRow {
  readonly name: string
  readonly description: string
  readonly hash: string
}

interface SkillFileRow {
  readonly path: string
  readonly mode: number
  readonly content: Uint8Array
}

interface ModeRow {
  readonly name: string
  readonly mode: string
}

interface RemovedSkillRow {
  readonly name: string
}

export interface SkillStoreService {
  readonly skills: (agentId: string) => Effect.Effect<ReadonlyArray<SkillInfo>, SkillError>
  readonly skillFiles: (
    agentId: string,
    name: string,
  ) => Effect.Effect<ReadonlyArray<SkillFile>, SkillError>
  readonly putSkill: (
    agentId: string,
    info: SkillInfo,
    files: ReadonlyArray<SkillFile>,
  ) => Effect.Effect<void, SkillError>
  readonly removeSkill: (agentId: string, name: string) => Effect.Effect<boolean, SkillError>
  readonly modes: (agentId: string) => Effect.Effect<ReadonlyMap<string, SkillMode>, SkillError>
  readonly setMode: (
    agentId: string,
    name: string,
    mode: SkillMode,
  ) => Effect.Effect<void, SkillError>
  readonly clearMode: (agentId: string, name: string) => Effect.Effect<void, SkillError>
}

export class SkillStore extends Context.Service<SkillStore, SkillStoreService>()(
  '@blob-1/core/skills/store/SkillStore',
) {
  static readonly layer = Layer.suspend(() => Layer.effect(SkillStore, makeSkillStore()))
}

const makeSkillStore = Effect.fn('SkillStore.make')(function* () {
  const sql = yield* SqlClient.SqlClient

  const skills = Effect.fn('SkillStore.skills')(function* (agentId: string) {
    return yield* sql<SkillRow>`
      SELECT name, description, hash FROM skills
      WHERE agent_id = ${agentId}
      ORDER BY name
    `.pipe(Effect.mapError(skillError('skills')))
  })

  const skillFiles = Effect.fn('SkillStore.skillFiles')(function* (agentId: string, name: string) {
    return yield* sql<SkillFileRow>`
      SELECT path, mode, content FROM skill_files
      WHERE agent_id = ${agentId} AND skill = ${name}
      ORDER BY path
    `.pipe(Effect.mapError(skillError('skillFiles')))
  })

  const putSkill = Effect.fn('SkillStore.putSkill')(function* (
    agentId: string,
    info: SkillInfo,
    files: ReadonlyArray<SkillFile>,
  ) {
    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          yield* sql`
            INSERT INTO skills (agent_id, name, description, hash)
            VALUES (${agentId}, ${info.name}, ${info.description}, ${info.hash})
            ON CONFLICT(agent_id, name) DO UPDATE SET
              description = excluded.description,
              hash = excluded.hash
          `
          yield* sql`
            DELETE FROM skill_files
            WHERE agent_id = ${agentId} AND skill = ${info.name}
          `
          for (const file of files) {
            yield* sql`
              INSERT INTO skill_files (agent_id, skill, path, mode, content)
              VALUES (${agentId}, ${info.name}, ${file.path}, ${file.mode}, ${file.content})
            `
          }
        }),
      )
      .pipe(Effect.mapError(skillError('putSkill')))
  })

  const removeSkill = Effect.fn('SkillStore.removeSkill')(function* (
    agentId: string,
    name: string,
  ) {
    const rows = yield* sql<RemovedSkillRow>`
      DELETE FROM skills
      WHERE agent_id = ${agentId} AND name = ${name}
      RETURNING name
    `.pipe(Effect.mapError(skillError('removeSkill')))
    return rows.length > 0
  })

  const modes = Effect.fn('SkillStore.modes')(function* (agentId: string) {
    const rows = yield* sql<ModeRow>`
      SELECT name, mode FROM agent_skill_modes
      WHERE agent_id = ${agentId}
    `.pipe(Effect.mapError(skillError('modes')))
    const modesByName = new Map<string, SkillMode>()
    for (const row of rows) {
      const mode = parseSkillMode(row.mode)
      if (mode === undefined || mode === 'both') {
        return yield* invalidSkill('modes', `invalid skill mode '${row.mode}'`)
      }
      modesByName.set(row.name, mode)
    }
    return modesByName
  })

  const setMode = Effect.fn('SkillStore.setMode')(
    function* (agentId: string, name: string, mode: SkillMode) {
      if (mode === 'both') {
        yield* sql`
          DELETE FROM agent_skill_modes
          WHERE agent_id = ${agentId} AND name = ${name}
        `
        return
      }
      yield* sql`
        INSERT INTO agent_skill_modes (agent_id, name, mode)
        VALUES (${agentId}, ${name}, ${mode})
        ON CONFLICT (agent_id, name) DO UPDATE SET mode = excluded.mode
      `
    },
    Effect.mapError(skillError('setMode')),
  )

  const clearMode = Effect.fn('SkillStore.clearMode')(function* (agentId: string, name: string) {
    yield* sql`
      DELETE FROM agent_skill_modes
      WHERE agent_id = ${agentId} AND name = ${name}
    `.pipe(Effect.mapError(skillError('clearMode')))
  })

  return SkillStore.of({
    skills,
    skillFiles,
    putSkill,
    removeSkill,
    modes,
    setMode,
    clearMode,
  })
})
