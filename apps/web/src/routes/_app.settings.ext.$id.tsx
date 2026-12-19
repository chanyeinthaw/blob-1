import { createFileRoute } from '@tanstack/react-router'

import { ExtensionAppPage } from '~/features/settings/ExtensionAppPage'

export const Route = createFileRoute('/_app/settings/ext/$id')({
  component: SettingsExtensionAppRoute,
})

function SettingsExtensionAppRoute() {
  const { id } = Route.useParams()
  return <ExtensionAppPage id={id} />
}
