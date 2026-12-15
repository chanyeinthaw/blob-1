import { BuiltinSurface } from '@blob-1/contracts'
import { createFileRoute, redirect } from '@tanstack/react-router'
import { Schema } from 'effect'

const builtin = Schema.is(BuiltinSurface)

export const Route = createFileRoute('/settings/chat')({
  validateSearch: (search): { open?: BuiltinSurface } =>
    builtin(search.open) ? { open: search.open } : {},
  beforeLoad: ({ search }) => {
    throw redirect({ to: '/', search, replace: true })
  },
})
