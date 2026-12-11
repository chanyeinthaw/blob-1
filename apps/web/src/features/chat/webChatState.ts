import { Atom } from 'effect/reactivity'

import { request } from '~/lib/client/api.ts'
import { AppRuntime } from '~/lib/runtime.ts'

export const webChatAtomFor = Atom.family((agentId: string) =>
  AppRuntime.atom(request('chat.history', { agentId, before: null })).pipe(Atom.keepAlive),
)
