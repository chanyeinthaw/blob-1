import { BuiltinSurface } from '@blob-1/contracts'
import { createFileRoute } from '@tanstack/react-router'
import { Schema } from 'effect'

import { Shell } from '~/components/layout/Shell'
import { Workspace } from '~/features/workspace/Workspace'
import { requireSession } from '~/lib/session'

const builtin = Schema.is(BuiltinSurface)

export const Route = createFileRoute('/')({
  beforeLoad: requireSession,
  validateSearch: (search): { open?: BuiltinSurface } =>
    builtin(search.open) ? { open: search.open } : {},
  component: HomeRoute,
})

function HomeRoute() {
  const { open } = Route.useSearch()
  return (
    <Shell>
      <Workspace initial={open} />
    </Shell>
  )
}
