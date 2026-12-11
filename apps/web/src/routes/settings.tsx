import { createFileRoute } from '@tanstack/react-router'

import { SettingsShell } from '~/features/settings/SettingsShell.tsx'

export const Route = createFileRoute('/settings')({ component: SettingsShell })
