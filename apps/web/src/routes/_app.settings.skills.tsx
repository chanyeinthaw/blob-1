import { createFileRoute } from '@tanstack/react-router'

import { SkillsPage } from '~/features/bots/BotSkillsPage'

export const Route = createFileRoute('/_app/settings/skills')({
  component: SettingsSkillsRoute,
})

function SettingsSkillsRoute() {
  return <SkillsPage />
}
