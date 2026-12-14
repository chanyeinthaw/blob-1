import { createFileRoute, redirect } from '@tanstack/react-router'

export const Route = createFileRoute('/settings/secrets')({
  beforeLoad: () => {
    throw redirect({ to: '/', search: { open: 'Secrets' }, replace: true })
  },
})
