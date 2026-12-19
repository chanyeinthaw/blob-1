import { Effect, type Schema } from 'effect'
import type { MessengerPlace } from '@blob-1/contracts'
import { problem } from '@blob-1/shared'
import { expandShares } from '@blob-1/secrets'
import { str } from '@blob-1/shared/arguments'
import {
  decodeOptionalStrings,
  encodeOutboundFiles,
  readOutboundFiles,
  type EncodedOutboundFile,
} from './files.ts'
import { extensionLookup } from './lookup.ts'
import type { Target } from './routing.ts'
import type { Messenger, SendContext, Transport } from './registry.ts'

const validateOutbound = Effect.fn('Messenger.validateOutbound')(function* (
  target: Target,
  p: Schema.JsonObject,
  text: string,
  filePaths: readonly string[],
) {
  if (target.original && !target.original.message)
    return yield* problem('Missing original message ID')
  if (p.ui !== undefined) return yield* problem('UI is supported in web chat only')
  if (!text.trim() && !filePaths.length)
    return yield* problem('Supply message text or files to attach')
  if (!target.place.dm && text.includes('[share:'))
    return yield* problem('Share secrets only in a DM or web chat')
})

const buildSendFrame = (
  target: Target,
  text: string,
  context: SendContext,
  mention: readonly string[],
  files: readonly EncodedOutboundFile[],
) => {
  const base = {
    type: 'messenger.send',
    place: target.place,
    text,
    reply: target.original?.message ?? null,
    inline: target.original?.inline === true,
    first: context.first,
    thread: context.thread,
    mention: [...mention],
    files: [...files],
  }
  return target.original?.author.id
    ? ({ ...base, author: target.original.author.id } satisfies Schema.JsonObject)
    : (base satisfies Schema.JsonObject)
}

export const extensionMessenger = Effect.gen(function* () {
  const services =
    yield* Effect.context<
      Effect.Services<
        | ReturnType<typeof expandShares>
        | ReturnType<typeof readOutboundFiles>
        | ReturnType<ReturnType<typeof extensionLookup>>
      >
    >()
  const bind = Effect.provideContext(services)
  return (id: string, origins: readonly string[], request: Transport) => {
    const send = Effect.fn('ExtensionMessenger.send')(function* (
      target: Target,
      p: Schema.JsonObject,
      context: SendContext,
    ) {
      const text = str(p, 'text')
      const mention = yield* decodeOptionalStrings(p.mention, 'mention')
      const filePaths = yield* decodeOptionalStrings(p.files, 'files')
      yield* validateOutbound(target, p, text, filePaths)
      const files = encodeOutboundFiles(yield* readOutboundFiles(filePaths))
      const body = text ? yield* expandShares(text) : ''
      yield* request(buildSendFrame(target, body, context, mention, files))
      return 'Sent via ' + id
    })
    const typing = Effect.fn('ExtensionMessenger.typing')(function* (
      place: typeof MessengerPlace.Type,
    ) {
      yield* request({ type: 'messenger.typing', place }).pipe(Effect.asVoid)
    })
    const lookup = extensionLookup(id, request)
    return {
      id,
      origins,
      send: (target, p, context) =>
        send(target, p, context).pipe(
          bind,
          Effect.mapError(e => problem(e.message)),
        ),
      typing: place =>
        typing(place).pipe(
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
