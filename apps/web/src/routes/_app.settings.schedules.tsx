import { createFileRoute } from '@tanstack/react-router'

import { SchedulesPage } from '~/features/schedules/SchedulesPage'

export const Route = createFileRoute('/_app/settings/schedules')({
  component: SettingsSchedulesRoute,
})

function SettingsSchedulesRoute() {
  return <SchedulesPage />
}
