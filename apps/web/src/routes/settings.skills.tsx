import { createFileRoute, redirect } from '@tanstack/react-router'

export const Route = createFileRoute('/settings/skills')({
  beforeLoad: () => {
    throw redirect({ to: '/', search: { open: 'Skills' }, replace: true })
  },
})
