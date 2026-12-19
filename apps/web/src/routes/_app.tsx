import { createFileRoute, Outlet } from '@tanstack/react-router'

import { AppLayout } from '~/components/layout/AppLayout'
import { Shell } from '~/components/layout/Shell'
import { requireSession } from '~/lib/session'

export const Route = createFileRoute('/_app')({
  beforeLoad: requireSession,
  component: AppShellRoute,
})

function AppShellRoute() {
  return (
    <Shell>
      <AppLayout>
        <Outlet />
      </AppLayout>
    </Shell>
  )
}
