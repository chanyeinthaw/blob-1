import { Effect, type Schema } from 'effect'
import { problem } from '@blob-1/shared'
import { expandShares } from '@blob-1/secrets'
import { str } from '@blob-1/shared/arguments'
import { extensionLookup } from './lookup.ts'
import type { Target } from './routing.ts'
import type { Messenger, Transport } from './registry.ts'
const validateOutbound = Effect.fn('Messenger.validateOutbound')(function* (
  target: Target,
  p: Schema.JsonObject,
  text: string,
) {
  if (target.original && !target.original.message)
    return yield* problem('Missing original message ID')
  if (!text.trim() || p.ui !== undefined || p.files !== undefined)
    return yield* problem('Messenger destinations accept text only')
  if (!target.place.dm && text.includes('[share:'))
    return yield* problem('Share secrets only in a DM or web chat')
})

export const extensionMessenger = Effect.gen(function* () {
  const services =
    yield* Effect.context<
      Effect.Services<
        ReturnType<typeof expandShares> | ReturnType<ReturnType<typeof extensionLookup>>
      >
    >()
  const bind = Effect.provideContext(services)
  return (id: string, origins: readonly string[], request: Transport) => {
    const send = Effect.fn('ExtensionMessenger.send')(function* (
      target: Target,
      p: Schema.JsonObject,
    ) {
      const text = str(p, 'text')
      yield* validateOutbound(target, p, text)
      yield* request({
        type: 'messenger.send',
        place: target.place,
        text: yield* expandShares(text),
        reply: target.original?.message ?? null,
        inline: target.original?.inline === true,
      })
      return 'Sent via ' + id
    })
    const lookup = extensionLookup(id, request)
    return {
      id,
      origins,
      send: (target, p) =>
        send(target, p).pipe(
          bind,
          Effect.mapError(e => problem(e.message)),
        ),
      lookup: (...args) =>
        lookup(...args).pipe(
          bind,
          Effect.mapError(e => problem(e.message)),
        ),
    } satisfies Messenger
  }
})
