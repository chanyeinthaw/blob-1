import { Schema } from 'effect'
import { OkReply } from './shared.ts'

export const AuthState = Schema.Literals(['setup', 'locked', 'unauthenticated', 'authenticated'])
export type AuthState = typeof AuthState.Type

export const RekeyReply = Schema.Struct({
  reencryptedRows: Schema.Finite,
})
export type RekeyReply = typeof RekeyReply.Type

export const securityRequests = {
  'security.rekey': {
    request: Schema.Struct({ currentKey: Schema.String, newKey: Schema.String }),
    reply: RekeyReply,
  },
  'security.setPassword': {
    request: Schema.Struct({ currentPassword: Schema.String, newPassword: Schema.String }),
    reply: OkReply,
  },
} as const
