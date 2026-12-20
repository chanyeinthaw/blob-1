import { createFileRoute } from '@tanstack/react-router'

import { WebChatPage } from '~/features/webchat/WebChatPage'

export const Route = createFileRoute('/_app/t/$threadId')({
  component: ChatThreadRoute,
})

function ChatThreadRoute() {
  const { threadId } = Route.useParams()
  const parsed = /^\d+$/.test(threadId) ? Number(threadId) : undefined
  return <WebChatPage threadId={parsed && parsed > 0 ? parsed : undefined} />
}
