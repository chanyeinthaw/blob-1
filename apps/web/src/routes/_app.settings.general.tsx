import { createFileRoute } from '@tanstack/react-router'

import { GeneralPage } from '~/features/general/GeneralPage'

export const Route = createFileRoute('/_app/settings/general')({
  component: SettingsGeneralRoute,
})

function SettingsGeneralRoute() {
  return <GeneralPage />
}
