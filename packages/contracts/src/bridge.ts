import { Schema } from 'effect'
import { WatchLevel } from './features.ts'
import { EmptyPayload, OkReply } from './shared.ts'

// ---- What the extension and Blob-1 say to each other. `packages/bridge/src/wire.blood` has the same. ----

/** Raise it when a frame changes for those already out there. Unknown frames are ignored. */
export const BRIDGE_PROTOCOL = 1

export const BridgePerson = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  bot: Schema.optional(Schema.Boolean),
})
export type BridgePerson = typeof BridgePerson.Type

export const BridgeRoom = Schema.Struct({
  id: Schema.String,
  /** As it should show, such as `#general`. */
  name: Schema.String,
  /** A private chat of the owner's with one person. */
  direct: Schema.Boolean,
})
export type BridgeRoom = typeof BridgeRoom.Type

/** Its text names people as `<@id>` and channels as `<#id>`, whose names may be learned later. */
export const BridgeMessage = Schema.Struct({
  id: Schema.String,
  room: BridgeRoom,
  thread: Schema.optional(Schema.String),
  author: BridgePerson,
  text: Schema.String,
  at: Schema.String,
  url: Schema.String,
  /** It mentions the owner, answers them or is private. */
  toMe: Schema.Boolean,
  files: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      mime: Schema.optional(Schema.String),
      size: Schema.optional(Schema.Finite),
      url: Schema.String,
    }),
  ),
})
export type BridgeMessage = typeof BridgeMessage.Type

/** `silent`: it is open, but the extension sees nothing. */
export const AccountStatus = Schema.Literals(['live', 'signed-out', 'no-tab', 'silent'])
export type AccountStatus = typeof AccountStatus.Type

const ReportedAccount = Schema.Struct({
  /** The service and what it calls the account, `slack:T0123`. */
  id: Schema.String,
  service: Schema.String,
  name: Schema.String,
  url: Schema.String,
  me: BridgePerson,
  status: AccountStatus,
})
export type ReportedAccount = typeof ReportedAccount.Type

export const ToBlob = Schema.Union([
  Schema.Struct({
    type: Schema.Literal('pair'),
    protocol: Schema.Int,
    code: Schema.String,
    name: Schema.String,
  }),
  Schema.Struct({
    type: Schema.Literal('hello'),
    protocol: Schema.Int,
    token: Schema.String,
  }),
  Schema.Struct({
    type: Schema.Literal('accounts'),
    accounts: Schema.Array(ReportedAccount),
  }),
  Schema.Struct({
    type: Schema.Literal('rooms'),
    account: Schema.String,
    rooms: Schema.Array(BridgeRoom),
  }),
  /** One that is new or has another name, or with `gone` is there no more. */
  Schema.Struct({
    type: Schema.Literal('room'),
    account: Schema.String,
    room: BridgeRoom,
    gone: Schema.Boolean,
  }),
  Schema.Struct({
    type: Schema.Literal('people'),
    account: Schema.String,
    people: Schema.Array(BridgePerson),
  }),
  /** Oldest first, and answered with an `ack` of its number. */
  Schema.Struct({
    type: Schema.Literal('messages'),
    account: Schema.String,
    seq: Schema.Int,
    messages: Schema.Array(BridgeMessage),
  }),
  Schema.Struct({
    type: Schema.Literal('set'),
    account: Schema.String,
    on: Schema.Boolean,
  }),
  Schema.Struct({ type: Schema.Literal('ping') }),
])
export type ToBlob = typeof ToBlob.Type

export const FromBlob = Schema.Union([
  Schema.Struct({ type: Schema.Literal('paired'), token: Schema.String }),
  Schema.Struct({
    type: Schema.Literal('refused'),
    reason: Schema.Literals(['code', 'token', 'protocol']),
  }),
  /** Which accounts Blob-1 reads. Nothing of the others is sent. */
  Schema.Struct({ type: Schema.Literal('reading'), on: Schema.Array(Schema.String) }),
  Schema.Struct({ type: Schema.Literal('ack'), seq: Schema.Int }),
  Schema.Struct({ type: Schema.Literal('pong') }),
])
export type FromBlob = typeof FromBlob.Type

// ---- The settings page ----

export const BridgeAccount = Schema.Struct({
  id: Schema.String,
  service: Schema.String,
  name: Schema.String,
  /** The owner's name there. */
  me: Schema.String,
  on: Schema.Boolean,
  /** `offline` when no connected browser has it. */
  status: Schema.Literals(['live', 'signed-out', 'no-tab', 'silent', 'offline']),
  level: WatchLevel,
  directLevel: Schema.NullOr(WatchLevel),
  /** A channel that is not listed follows its account. */
  channelLevels: Schema.Array(Schema.Struct({ id: Schema.String, level: WatchLevel })),
  channels: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
})
export type BridgeAccount = typeof BridgeAccount.Type

export const BridgesStatus = Schema.Struct({
  accounts: Schema.Array(BridgeAccount),
  browsers: Schema.Array(
    Schema.Struct({ id: Schema.String, name: Schema.String, online: Schema.Boolean }),
  ),
})
export type BridgesStatus = typeof BridgesStatus.Type

/** The channel that stands for all direct messages in `bridges.setLevel`. */
export const DIRECT_CHANNEL = 'direct'

export const bridgeRequests = {
  'bridges.status': { request: EmptyPayload, reply: BridgesStatus },
  /** A code that pairs one browser. The link for it is `<server>/pair#<code>`. */
  'bridges.startCode': {
    request: EmptyPayload,
    reply: Schema.Struct({ code: Schema.String, expiresAt: Schema.Finite }),
  },
  'bridges.switch': {
    request: Schema.Struct({ id: Schema.String, on: Schema.Boolean }),
    reply: OkReply,
  },
  'bridges.setLevel': {
    request: Schema.Struct({
      id: Schema.String,
      /** Without one it is the account's own level. */
      channelId: Schema.NullOr(Schema.String),
      level: Schema.NullOr(WatchLevel),
    }),
    reply: OkReply,
  },
  'bridges.remove': { request: Schema.Struct({ id: Schema.String }), reply: OkReply },
  'bridges.unpair': { request: Schema.Struct({ id: Schema.String }), reply: OkReply },
} as const
