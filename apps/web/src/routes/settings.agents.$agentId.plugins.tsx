import { createFileRoute } from '@tanstack/react-router'

import { AgentPluginsPage } from '~/features/settings/AgentPluginsPage.tsx'

export const Route = createFileRoute('/settings/agents/$agentId/plugins')({
  component: AgentPluginsRoute,
})

function AgentPluginsRoute() {
  const { agentId } = Route.useParams()
  return <AgentPluginsPage agentId={agentId} isListView={false} />
}
