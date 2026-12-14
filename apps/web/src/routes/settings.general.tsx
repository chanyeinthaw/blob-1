import { createFileRoute, redirect } from '@tanstack/react-router'

export const Route = createFileRoute('/settings/general')({
  beforeLoad: () => {
    throw redirect({ to: '/', search: { open: 'General' }, replace: true })
  },
})
