import { Effect } from 'effect'

import {
  registerWebhookListRoute,
  registerWebhookRoute,
  runWebhookTool,
  WEBHOOK_TOOL_DESCRIPTION,
  WebhookToolInput,
} from './lib/webhooks.ts'

export const main = Effect.gen(function* () {
  yield* registerWebhookRoute
  yield* registerWebhookListRoute

  yield* Agent.Tools.register({
    name: 'webhook',
    description: WEBHOOK_TOOL_DESCRIPTION,
    scope: ['chat', 'task'],
    input: WebhookToolInput,
    run: runWebhookTool,
  })

  yield* Agent.Log.info('webhooks plugin registered')
})
