import { backups } from './backups/backups.ts'
import { Effect, Schema, Scope } from 'effect'
import { json } from './shared/encoding.ts'
import { problem } from './shared/services.ts'
import { openMemory } from './memory/memory.ts'
import { mcp } from './mcp/mcp.ts'
import { extensions } from './extensions/extensions.ts'
import { seed, skillRoutes } from './skills/skills.ts'
import { settingsRoutes } from './web/settings.ts'
import { scheduleRoutes } from './automation/schedule.ts'
import { modelRoutes } from './models/models.ts'
import { secretRoutes } from './security/secrets.ts'

export const runtime = Effect.gen(function* () {
  yield* seed
  const scope = yield* Scope.Scope
  const extension = yield* extensions
  const servers = yield* mcp
  const memory = yield* openMemory
  const actions = [
    ...extension.routes,
    ...(yield* settingsRoutes),
    ...(yield* scheduleRoutes),
    ...(yield* skillRoutes),
  ]
  const routes = [
    ...(yield* backups),
    ...actions,
    ...servers.routes,
    ...(yield* modelRoutes),
    ...(yield* secretRoutes),
  ]
  const action = Effect.fn('action')(function* (name: string, args: Schema.JsonObject) {
    const match = actions.find(([key]) => key === name)
    if (!match) return yield* problem('Unsupported action ' + name)
    const result = yield* match[1](args)
    return yield* json(result)
  })
  yield* extension.startup
  return { scope, extension, servers, memory, routes, action }
})
export type Runtime = Effect.Success<typeof runtime>
