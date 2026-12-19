import { createFileRoute, Outlet, useParams } from '@tanstack/react-router'

import { InboxPage } from '~/features/inbox/InboxPage'

export const Route = createFileRoute('/_app/inbox')({
  component: InboxRoute,
})

function InboxRoute() {
  const { id } = useParams({ strict: false })
  const selectedId = id !== undefined && /^\d+$/.test(id) ? Number(id) : undefined
  return (
    <>
      <InboxPage selectedId={selectedId} />
      <Outlet />
    </>
  )
}
