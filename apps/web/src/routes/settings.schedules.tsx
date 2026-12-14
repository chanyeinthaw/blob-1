import { createFileRoute, redirect } from '@tanstack/react-router'

export const Route = createFileRoute('/settings/schedules')({
  beforeLoad: () => {
    throw redirect({ to: '/', search: { open: 'Schedules' }, replace: true })
  },
})
