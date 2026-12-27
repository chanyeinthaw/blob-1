import { Schema } from 'effect'

import { EmptyPayload, OkReply } from './shared.ts'

/** What the Mac app asks before it offers to update the server it is connected to. */
export const updateRequests = {
  'updates.get': {
    request: EmptyPayload,
    reply: Schema.Struct({
      version: Schema.String,
      /** Whether this server can replace itself: it has a launcher that starts it again. */
      canInstall: Schema.Boolean,
      /** An update is on its way or being tried. */
      pending: Schema.Boolean,
    }),
  },
  /** Answers once the release is downloaded. The server then restarts, or goes back if it fails. */
  'updates.install': { request: Schema.Struct({ version: Schema.String }), reply: OkReply },
}
