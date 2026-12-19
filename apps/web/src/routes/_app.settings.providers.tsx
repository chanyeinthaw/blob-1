import { createFileRoute } from '@tanstack/react-router'

import { ModelsPage } from '~/features/models/ModelsPage'

export const Route = createFileRoute('/_app/settings/providers')({
  component: SettingsProvidersRoute,
})

function SettingsProvidersRoute() {
  return <ModelsPage initialTab="providers" />
}
