import { createFileRoute } from '@tanstack/react-router'
import { Predicate } from 'effect'

import type { PluginPanelSearch } from '~/features/chat/PluginPanel.tsx'
import { WebChatPage } from '~/features/chat/WebChatPage.tsx'

export const Route = createFileRoute('/agents/$agentId')({
  validateSearch: search => {
    const output: PluginPanelSearch = {}
    if (Predicate.isString(search.panel)) output.panel = search.panel
    if (Predicate.isString(search.tab)) output.tab = search.tab
    return output
  },
  component: AgentChatRoute,
})

function AgentChatRoute() {
  const { agentId } = Route.useParams()
  return <WebChatPage agentId={agentId} />
}
