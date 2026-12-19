import { createFileRoute } from '@tanstack/react-router'

import { GeneralPage } from '~/features/general/GeneralPage'

export const Route = createFileRoute('/_app/settings/')({
  component: SettingsIndexRoute,
})

function SettingsIndexRoute() {
  return <GeneralPage />
}
