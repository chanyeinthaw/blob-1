import { createFileRoute } from '@tanstack/react-router'

import { SecretsPage } from '~/features/secrets/SecretsPage'

export const Route = createFileRoute('/_app/settings/secrets')({
  component: SettingsSecretsRoute,
})

function SettingsSecretsRoute() {
  return <SecretsPage />
}
