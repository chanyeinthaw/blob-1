import { Context, Effect } from 'effect'

import { ChatLoop } from '../../loops/index.ts'
import type { WebChatService } from '../../messengers/index.ts'
import type { AgentRegistry } from '../../serve/agents.ts'

export const agentBusy = Effect.fn('agentBusy')(function* (
  registry: AgentRegistry,
  webChat: WebChatService,
  agentId: string,
) {
  const entry = registry.entries.get(agentId)
  const chatBusy = entry === undefined ? false : yield* Context.get(entry.context, ChatLoop).busy
  const web = yield* webChat.status(agentId)
  return chatBusy || web.working
})
