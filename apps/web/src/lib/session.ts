import { Session } from '@blob-1/client/session'
import type { AuthState } from '@blob-1/contracts'
import { redirect } from '@tanstack/react-router'
import { Effect } from 'effect'

import { extensionsPageAtom } from '~/features/extensions/extensionsState'
import { inboxPageAtom } from '~/features/inbox/inboxState'
import { modelsPageAtom } from '~/features/models/modelsState'
import { webchatPageAtom } from '~/features/webchat/webchatState'
import { registry } from './registry'
import { sessionLayer } from './runtime'

let confirmedSignedIn = false

export function markSignedIn() {
  confirmedSignedIn = true
}

export function clearSignedIn() {
  confirmedSignedIn = false
}

export const fetchAuthState = (): Promise<AuthState | 'unreachable'> =>
  Effect.runPromise(
    Effect.flatMap(Session, session => session.state).pipe(
      Effect.orElseSucceed(() => 'unreachable' as const),
      Effect.provide(sessionLayer),
    ),
  )

let inflight: Promise<AuthState | 'unreachable'> | null = null
const authState = () => {
  if (inflight) return inflight
  const pending = fetchAuthState()
  inflight = pending
  void pending.finally(() => {
    if (inflight === pending) inflight = null
  })
  return pending
}
void authState()

/** Starts the first screen's requests while the route code is still loading. */
const prefetch = () => {
  registry.get(modelsPageAtom)
  registry.get(webchatPageAtom)
  registry.get(inboxPageAtom)
  registry.get(extensionsPageAtom)
}

export async function requireSession() {
  if (confirmedSignedIn) return
  const state = await authState()
  if (state === 'authenticated') {
    confirmedSignedIn = true
    prefetch()
  } else if (state !== 'unreachable') {
    throw redirect({ to: '/login', replace: true })
  }
}

export async function skipSignInWhenSignedIn() {
  if (confirmedSignedIn) {
    throw redirect({ to: '/', replace: true })
  }
  const state = await authState()
  if (state === 'authenticated') {
    confirmedSignedIn = true
    throw redirect({ to: '/', replace: true })
  }
}
