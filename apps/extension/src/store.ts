import { Context, Effect, Layer, Option, Schema } from 'effect'

/** Chrome ends the background whenever it is idle, so what has to last is kept. */
const Saved = Schema.Struct({
  /** The Blob-1 this browser is paired with. */
  pairing: Schema.optional(
    Schema.NullOr(Schema.Struct({ server: Schema.String, token: Schema.String })),
  ),
  /** The workspaces Blob-1 reads here, as it last said. */
  reading: Schema.optional(Schema.Array(Schema.String)),
  /** Messages Blob-1 does not have yet, oldest first. */
  outbox: Schema.optional(Schema.Array(Schema.Struct({ n: Schema.Int, text: Schema.String }))),
})
export type Saved = typeof Saved.Type

const decode = Schema.decodeUnknownOption(Saved)

export class Store extends Context.Service<
  Store,
  { readonly load: Effect.Effect<Saved>; readonly save: (part: Saved) => Effect.Effect<void> }
>()('@blob-1/extension/store') {
  static readonly layer = Layer.succeed(this, {
    load: Effect.promise(() => chrome.storage.local.get(null)).pipe(
      Effect.map(saved => Option.getOrElse(decode(saved), (): Saved => ({}))),
    ),
    save: part => Effect.promise(() => chrome.storage.local.set(part)),
  })
}
