import { createFileRoute } from '@tanstack/react-router'

export const Route = createFileRoute('/_app/inbox/')({
  component: InboxIndexRoute,
})

function InboxIndexRoute() {
  return null
}
