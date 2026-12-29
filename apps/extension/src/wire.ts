import { Schema } from 'effect'

// ---- What the extension and Blob-1 say to each other. `packages/bridge/src/wire.blood` has the same. ----

export const LINE_PROTOCOL = 1

export type ToBlob =
  | Readonly<{ type: 'pair'; protocol: number; code: string; name: string }>
  | Readonly<{ type: 'hello'; protocol: number; token: string }>
  /** The workspaces that have a tab now. It comes often, which also keeps the line open. */
  | Readonly<{ type: 'open'; open: ReadonlyArray<string> }>

/** What a page said, unread. `i` counts them on this socket, from 1. One with a number `n` is answered with `ack` once it is safe. */
export const pageFrame = (i: number, n: number, page: string) =>
  `{"type":"page","i":${i},"n":${n},"page":${page}}`

export const FromBlob = Schema.Union([
  Schema.Struct({ type: Schema.Literal('paired'), token: Schema.String }),
  Schema.Struct({
    type: Schema.Literal('refused'),
    reason: Schema.Literals(['code', 'token', 'protocol']),
  }),
  /** Which workspaces this browser reads. Nothing of others is passed on but their names. */
  Schema.Struct({ type: Schema.Literal('reading'), on: Schema.Array(Schema.String) }),
  Schema.Struct({ type: Schema.Literal('ack'), n: Schema.Int }),
])
export type FromBlob = typeof FromBlob.Type

// ---- Inside the extension ----

/** What `slack.js` said, as `relay.ts` hands it over. */
export const PageSaid = Schema.Struct({ from: Schema.Literal('blob-1'), text: Schema.String })
export type PageSaid = typeof PageSaid.Type

/** As much of it as matters here. */
export const PageFrame = Schema.Struct({
  type: Schema.String,
  account: Schema.optional(Schema.String),
})

/** Asks a page to say everything again. */
export const RETELL = 'blob-retell'

/** What the popup asks of the background, which answers with a `View`. */
export const PopupAsk = Schema.Union([
  Schema.Struct({ ask: Schema.Literals(['look', 'unpair', 'open']) }),
  Schema.Struct({ ask: Schema.Literal('pair'), link: Schema.String }),
])
export type PopupAsk = typeof PopupAsk.Type

export const View = Schema.Struct({
  /** Where Blob-1 is, once paired. */
  server: Schema.NullOr(Schema.String),
  isPairing: Schema.Boolean,
  isConnected: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
})
export type View = typeof View.Type
