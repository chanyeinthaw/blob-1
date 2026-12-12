import { Session } from '@blob-1/client/session'
import type { AuthState } from '@blob-1/contracts'
import { redirect } from '@tanstack/react-router'
import { Effect } from 'effect'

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

export async function requireSession() {
  if (confirmedSignedIn) return
  const state = await fetchAuthState()
  if (state === 'authenticated') {
    confirmedSignedIn = true
  } else if (state !== 'unreachable') {
    throw redirect({ to: '/login', replace: true })
  }
}

export async function skipSignInWhenSignedIn() {
  if (confirmedSignedIn) {
    throw redirect({ to: '/settings/chat', replace: true })
  }
  const state = await fetchAuthState()
  if (state === 'authenticated') {
    confirmedSignedIn = true
    throw redirect({ to: '/settings/chat', replace: true })
  }
}
