import { createFileRoute } from '@tanstack/react-router'

import { ExtensionsPage } from '~/features/extensions/ExtensionsPage'

export const Route = createFileRoute('/_app/settings/extensions')({
  component: SettingsExtensionsRoute,
})

function SettingsExtensionsRoute() {
  return <ExtensionsPage filter="" />
}
