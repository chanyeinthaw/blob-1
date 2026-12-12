import { createFileRoute } from '@tanstack/react-router'

import { SkillsPage } from '~/features/bots/BotSkillsPage'

export const Route = createFileRoute('/settings/skills')({
  component: SkillsPage,
})
