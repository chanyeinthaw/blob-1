import { createFileRoute } from '@tanstack/react-router'

import { McpPage } from '~/features/mcp/McpPage'

export const Route = createFileRoute('/_app/settings/mcp')({
  component: SettingsMcpRoute,
})

function SettingsMcpRoute() {
  return <McpPage />
}
