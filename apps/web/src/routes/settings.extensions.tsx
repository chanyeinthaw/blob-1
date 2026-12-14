import { createFileRoute, redirect } from '@tanstack/react-router'

export const Route = createFileRoute('/settings/extensions')({
  beforeLoad: () => {
    throw redirect({ to: '/', search: { open: 'Extensions' }, replace: true })
  },
})
