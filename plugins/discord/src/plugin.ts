import { Effect } from 'effect'

import type { AgentEnv } from './agent/api.ts'
import type { DiscordTransport } from './lib/discordTypes.ts'
// oxlint-disable-next-line effect-local/no-service-constructor-imports -- the proof seam selects this transport implementation at the worker composition root
import { makeLeanDiscordTransport } from './lib/leanTransport.ts'
// oxlint-disable-next-line effect-local/no-service-constructor-imports -- the runtime is constructed around the selected proof/production transport
import { makeDiscordRuntime } from './lib/runtime.ts'
import { DISCORD_TOOL_DESCRIPTION, DiscordToolInput, runDiscordTool } from './lib/settings.ts'

declare global {
  var blobDiscordTransportFactory: ((token: string) => DiscordTransport) | undefined
}

const transportFactory = (token: string) =>
  globalThis.blobDiscordTransportFactory?.(token) ?? makeLeanDiscordTransport(token)

export const main: Effect.Effect<void, Error, AgentEnv> = Effect.gen(function* () {
  yield* Agent.Tools.register({
    name: 'discord',
    description: DISCORD_TOOL_DESCRIPTION,
    scope: ['chat'],
    input: DiscordToolInput,
    run: runDiscordTool,
  })

  const token = yield* Agent.Secrets.get('token')
  const transport = token === null ? null : transportFactory(token)
  const runtime = makeDiscordRuntime(transport)
  yield* Agent.Messenger.register('discord', runtime.messenger)

  if (transport === null) {
    yield* Agent.Log.warn('discord token is not configured; messenger operations will fail')
  } else {
    yield* Effect.forkDetach(runtime.consumeMessages)
    yield* Effect.forkDetach(
      transport
        .start(runtime.events)
        .pipe(
          Effect.catch(error => Agent.Log.error(`discord transport stopped: ${error.message}`)),
        ),
    )
  }

  yield* Agent.Log.info('discord plugin registered')
})
