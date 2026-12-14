import { createFileRoute, redirect } from '@tanstack/react-router'

export const Route = createFileRoute('/settings/backups')({
  beforeLoad: () => {
    throw redirect({ to: '/', search: { open: 'Backups' }, replace: true })
  },
})
