import { BridgeMessage, BridgePerson } from '@blob-1/contracts/bridge'
import { Context, Effect, Layer, Option, Schema } from 'effect'

/** The Blob-1 this browser is paired with. */
const Pairing = Schema.Struct({ server: Schema.String, token: Schema.String })
export type Pairing = typeof Pairing.Type

const Room = Schema.Struct({
  name: Schema.String,
  direct: Schema.Boolean,
  person: Schema.optional(Schema.String),
})

/** An account as it is kept. Chrome ends the background whenever it is idle, so memory alone would lose it. */
const Account = Schema.Struct({
  /** The service and what it calls the account. */
  id: Schema.String,
  service: Schema.String,
  name: Schema.String,
  url: Schema.String,
  me: Schema.optional(BridgePerson),
  people: Schema.Array(BridgePerson),
  rooms: Schema.Array(Schema.Tuple([Schema.String, Room])),
  /** When its page last heard something, and when its last message came, in milliseconds. */
  aliveAt: Schema.Finite,
  lastAt: Schema.Finite,
})
export type Account = typeof Account.Type

const Waiting = Schema.Struct({ account: Schema.String, message: BridgeMessage })
export type Waiting = typeof Waiting.Type

const Saved = Schema.Struct({
  pairing: Schema.optional(Schema.NullOr(Pairing)),
  accounts: Schema.optional(Schema.Array(Account)),
  /** The accounts Blob-1 reads, as it last said. */
  reading: Schema.optional(Schema.Array(Schema.String)),
  /** Messages Blob-1 does not have yet, oldest first. */
  outbox: Schema.optional(Schema.Array(Waiting)),
})
export type Saved = typeof Saved.Type

const decode = Schema.decodeUnknownOption(Saved)

export class Store extends Context.Service<
  Store,
  { readonly load: Effect.Effect<Saved>; readonly save: (part: Saved) => Effect.Effect<void> }
>()('@blob-1/extension/core/store') {
  static readonly layer = Layer.succeed(this, {
    load: Effect.promise(() => chrome.storage.local.get(null)).pipe(
      // What an older version kept in another form is learned again.
      Effect.map(saved => Option.getOrElse(decode(saved), (): Saved => ({}))),
    ),
    save: part => Effect.promise(() => chrome.storage.local.set(part)),
  })
}
