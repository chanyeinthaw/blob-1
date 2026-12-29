import { Schema } from 'effect'
import { WatchLevel } from './features.ts'
import { EmptyPayload, OkReply } from './shared.ts'

/** An account of a messenger that Blob-1 reads signed in as the owner, such as a Slack workspace. */
export const BridgeAccount = Schema.Struct({
  id: Schema.String,
  /** Such as `slack`. */
  service: Schema.String,
  name: Schema.String,
  /** The owner's name there. */
  me: Schema.String,
  status: Schema.Literals(['live', 'signed-out', 'connecting']),
  level: WatchLevel,
  directLevel: Schema.NullOr(WatchLevel),
  /** A channel that is not listed follows its account. */
  channelLevels: Schema.Array(Schema.Struct({ id: Schema.String, level: WatchLevel })),
  /** Their names are as they should show, such as `#general`. */
  channels: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
})
export type BridgeAccount = typeof BridgeAccount.Type

export const BridgesStatus = Schema.Struct({
  accounts: Schema.Array(BridgeAccount),
  /** Those that are signed in and not added. */
  found: Schema.Array(
    Schema.Struct({ id: Schema.String, service: Schema.String, name: Schema.String }),
  ),
  /** Whether the server has a browser to sign in with. */
  hasBrowser: Schema.Boolean,
})
export type BridgesStatus = typeof BridgesStatus.Type

/** The channel that stands for all direct messages in `bridges.setLevel`. */
export const DIRECT_CHANNEL = 'direct'

const ById = Schema.Struct({ id: Schema.String })
/** A page of the server's browser, by the id with which a screen shows it. */
const OpenedPage = Schema.Struct({ page: Schema.String })

export const bridgeRequests = {
  'bridges.status': { request: EmptyPayload, reply: BridgesStatus },
  /** The page to sign in on. It ends by itself once the owner is in, and what it found is in `found`. */
  'bridges.signIn': { request: Schema.Struct({ service: Schema.String }), reply: OpenedPage },
  'bridges.add': { request: Schema.Struct({ ids: Schema.Array(Schema.String) }), reply: OkReply },
  'bridges.setLevel': {
    request: Schema.Struct({
      id: Schema.String,
      /** Without one it is the account's own level. */
      channelId: Schema.NullOr(Schema.String),
      level: Schema.NullOr(WatchLevel),
    }),
    reply: OkReply,
  },
  'bridges.open': { request: ById, reply: OpenedPage },
  'bridges.reload': { request: ById, reply: OkReply },
  'bridges.remove': { request: ById, reply: OkReply },
} as const
