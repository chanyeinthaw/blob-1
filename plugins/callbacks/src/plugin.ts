import { Effect } from 'effect'

import {
  CALLBACK_TOOL_DESCRIPTION,
  CallbackToolInput,
  cleanupCallbackStore,
  registerCallbackRoute,
  runCallbackTool,
} from './lib/callbacks.ts'

export const main = Effect.gen(function* () {
  yield* cleanupCallbackStore
  yield* registerCallbackRoute

  yield* Agent.Tools.register({
    name: 'callback',
    description: CALLBACK_TOOL_DESCRIPTION,
    scope: ['chat', 'task'],
    input: CallbackToolInput,
    run: runCallbackTool,
  })

  yield* Agent.Log.info('callbacks plugin registered')
})
