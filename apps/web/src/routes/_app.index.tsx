import { createFileRoute } from '@tanstack/react-router'

import { WebChatPage } from '~/features/webchat/WebChatPage'

export const Route = createFileRoute('/_app/')({
  component: ChatRoute,
})

function ChatRoute() {
  return <WebChatPage />
}
