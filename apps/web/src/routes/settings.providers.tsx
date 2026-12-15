import { createFileRoute, redirect } from '@tanstack/react-router'

export const Route = createFileRoute('/settings/providers')({
  beforeLoad: () => {
    throw redirect({ to: '/', search: { open: 'Providers' }, replace: true })
  },
})
