import { createFileRoute } from '@tanstack/react-router'

import { WebChatPage } from '~/features/webchat/WebChatPage'

export const Route = createFileRoute('/settings/chat')({
  component: WebChatPage,
})
