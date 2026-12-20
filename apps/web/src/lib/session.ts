import { Session } from '@blob-1/client/session'
import type { AuthState } from '@blob-1/contracts'
import { Effect } from 'effect'

let confirmedSignedIn = false

export function isConfirmedSignedIn(): boolean {
  return confirmedSignedIn
}

export function markSignedIn() {
  confirmedSignedIn = true
}

export function clearSignedIn() {
  confirmedSignedIn = false
}

export const checkAuthState: Effect.Effect<AuthState | 'unreachable', never, Session> =
  Effect.flatMap(Session, session => session.state).pipe(
    Effect.orElseSucceed(() => 'unreachable' as const),
  )
