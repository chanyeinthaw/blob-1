import { createFileRoute } from '@tanstack/react-router'

import { AgentGeneralPage } from '~/features/settings/AgentGeneralPage.tsx'

export const Route = createFileRoute('/settings/agents/$agentId/')({
  component: AgentGeneralIndexRoute,
})

function AgentGeneralIndexRoute() {
  const { agentId } = Route.useParams()
  return <AgentGeneralPage agentId={agentId} isListView />
}
