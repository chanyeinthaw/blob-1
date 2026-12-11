import type { ReplyPayload, RequestPayload, RequestType } from '@blob-1/contracts'
import { Effect } from 'effect'

import { agentsHandlers } from './agents.ts'
import { backupsHandlers } from './backups.ts'
import { calendarHandlers } from './calendar.ts'
import { chatPage, pluginsReply, requireAgent } from './data.ts'
import { mcpHandlers } from './mcp.ts'
import { providersHandlers } from './providers.ts'
import { secretsHandlers } from './secrets.ts'
import { skillsHandlers } from './skills.ts'
import type { HandlerDeps } from './typesInternal.ts'

export type { HandlerDeps } from './typesInternal.ts'

type Handler<K extends RequestType> = (
  payload: RequestPayload<K>,
) => Effect.Effect<ReplyPayload<K>, string>

type Handlers = { readonly [K in RequestType]: Handler<K> }

export const webApiHandlers = (deps: HandlerDeps) => {
  const listPlugins: Handler<'plugins.list'> = Effect.fn('WebApi.listPlugins')(function* (
    payload: RequestPayload<'plugins.list'>,
  ) {
    yield* requireAgent(deps.sql, payload.agentId)
    return yield* pluginsReply(deps.plugins, payload.agentId)
  })

  const setPluginEnabled: Handler<'plugins.setEnabled'> = Effect.fn('WebApi.setPluginEnabled')(
    function* (payload: RequestPayload<'plugins.setEnabled'>) {
      yield* requireAgent(deps.sql, payload.agentId)
      const operation = payload.enabled
        ? deps.plugins.enable(payload.name, payload.agentId)
        : deps.plugins.disable(payload.name, payload.agentId)
      yield* operation.pipe(Effect.mapError(error => error.message))
      return yield* pluginsReply(deps.plugins, payload.agentId)
    },
  )

  const rollbackPlugin: Handler<'plugins.rollback'> = Effect.fn('WebApi.rollbackPlugin')(function* (
    payload: RequestPayload<'plugins.rollback'>,
  ) {
    yield* requireAgent(deps.sql, payload.agentId)
    yield* deps.plugins
      .rollback(payload.name, payload.agentId, payload.version)
      .pipe(Effect.mapError(error => error.message))
    return yield* pluginsReply(deps.plugins, payload.agentId)
  })

  const reloadPlugin: Handler<'plugins.reload'> = Effect.fn('WebApi.reloadPlugin')(function* (
    payload: RequestPayload<'plugins.reload'>,
  ) {
    yield* requireAgent(deps.sql, payload.agentId)
    yield* deps.plugins
      .reload(payload.name, payload.agentId)
      .pipe(Effect.mapError(error => error.message))
    return yield* pluginsReply(deps.plugins, payload.agentId)
  })

  const history: Handler<'chat.history'> = Effect.fn('WebApi.chatHistory')(function* (
    payload: RequestPayload<'chat.history'>,
  ) {
    yield* requireAgent(deps.sql, payload.agentId)
    return yield* chatPage(deps, payload.agentId, payload.before)
  })

  const sendChat: Handler<'chat.send'> = Effect.fn('WebApi.sendChat')(function* (
    payload: RequestPayload<'chat.send'>,
  ) {
    yield* requireAgent(deps.sql, payload.agentId)
    yield* deps.webChat
      .post(payload.agentId, payload.text)
      .pipe(Effect.mapError(error => error.message))
    return yield* chatPage(deps, payload.agentId, null)
  })

  return {
    ...agentsHandlers(deps),
    ...providersHandlers(deps),
    ...calendarHandlers(deps),
    ...secretsHandlers(deps),
    ...mcpHandlers(deps),
    ...skillsHandlers(deps),
    ...backupsHandlers(deps),
    'plugins.list': listPlugins,
    'plugins.setEnabled': setPluginEnabled,
    'plugins.rollback': rollbackPlugin,
    'plugins.reload': reloadPlugin,
    'chat.history': history,
    'chat.send': sendChat,
  } satisfies Handlers
}
