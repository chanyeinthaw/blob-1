import { createFileRoute } from '@tanstack/react-router'

export const Route = createFileRoute('/_app/inbox/$id')({
  component: InboxItemRoute,
})

function InboxItemRoute() {
  return null
}
