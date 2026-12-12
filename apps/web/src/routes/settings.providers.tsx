import { createFileRoute } from '@tanstack/react-router'

import { ModelsPage } from '~/features/models/ModelsPage'

export const Route = createFileRoute('/settings/providers')({
  component: ProvidersRoute,
})

function ProvidersRoute() {
  return <ModelsPage initialTab="providers" />
}
