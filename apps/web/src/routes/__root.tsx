import { createRootRoute, Navigate, Outlet } from '@tanstack/react-router'

import { Shell } from '~/components/layout/Shell.tsx'

export const Route = createRootRoute({ component: Root, notFoundComponent: NotFound })

function Root() {
  return (
    <Shell>
      <Outlet />
    </Shell>
  )
}

function NotFound() {
  return <Navigate to="/" replace />
}
