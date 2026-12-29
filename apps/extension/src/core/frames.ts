import { AccountStatus } from '@blob-1/contracts/bridge'
import { Schema } from 'effect'

/** What a page tells the background. `alive` says that its socket still hears something. */
export const PageEvent = Schema.Struct({
  from: Schema.Literal('blob-1'),
  service: Schema.String,
  /** What the service calls the account. */
  account: Schema.String,
  kind: Schema.Literals(['alive', 'closed', 'data']),
  /** In the service's own form. */
  data: Schema.optional(Schema.String),
})
export type PageEvent = typeof PageEvent.Type

/** What the popup asks of the background, which answers with a `View`. */
export const PopupAsk = Schema.Union([
  Schema.Struct({ ask: Schema.Literal('look') }),
  Schema.Struct({ ask: Schema.Literal('pair'), link: Schema.String }),
  Schema.Struct({ ask: Schema.Literal('unpair') }),
  Schema.Struct({ ask: Schema.Literal('set'), account: Schema.String, on: Schema.Boolean }),
  /** Shows the site, for one account or to sign in. */
  Schema.Struct({
    ask: Schema.Literal('open'),
    service: Schema.String,
    account: Schema.optional(Schema.String),
  }),
])
export type PopupAsk = typeof PopupAsk.Type

export const View = Schema.Struct({
  /** Where Blob-1 is, once paired. */
  server: Schema.NullOr(Schema.String),
  isPairing: Schema.Boolean,
  isConnected: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  services: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      accounts: Schema.Array(
        Schema.Struct({
          id: Schema.String,
          name: Schema.String,
          on: Schema.Boolean,
          status: AccountStatus,
          /** When its last message came, in milliseconds, or 0. */
          lastAt: Schema.Finite,
        }),
      ),
    }),
  ),
})
export type View = typeof View.Type
