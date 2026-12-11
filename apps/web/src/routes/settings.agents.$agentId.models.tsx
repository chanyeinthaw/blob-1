import { createFileRoute } from '@tanstack/react-router'

import { AgentModelsPage } from '~/features/settings/AgentModelsPage.tsx'

export const Route = createFileRoute('/settings/agents/$agentId/models')({
  component: AgentModelsRoute,
})

function AgentModelsRoute() {
  const { agentId } = Route.useParams()
  return <AgentModelsPage agentId={agentId} isListView={false} />
}
