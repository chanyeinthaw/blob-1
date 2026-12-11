import { createFileRoute } from '@tanstack/react-router'

import { AgentGeneralPage } from '~/features/settings/AgentGeneralPage.tsx'

export const Route = createFileRoute('/settings/agents/$agentId/general')({
  component: AgentGeneralRoute,
})

function AgentGeneralRoute() {
  const { agentId } = Route.useParams()
  return <AgentGeneralPage agentId={agentId} isListView={false} />
}
