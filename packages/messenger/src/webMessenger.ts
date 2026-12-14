import { Queue, Effect, type Schema } from 'effect'
import { slots } from '@blob-1/llm/models'
import { ok, problem } from '@blob-1/shared'
import type { RequestPayload, LookupMethod } from '@blob-1/contracts'
import { type Input, destination } from './routing.ts'
import { validateImages } from './images.ts'
import { webMessage, webHistory, sendMessage } from './web.ts'
import { MessengerStore } from '@blob-1/storage/messenger'
import { json } from '@blob-1/shared/encoding'
import { str } from '@blob-1/shared/arguments'
import type { Messenger } from './registry.ts'
const webPlace = { channel: 'web', thread: null, dm: true }
const webId = Effect.fn('Lookup.webId')(function* (id: string) {
  if (!/^\d+$/.test(id) || !Number.isSafeInteger(Number(id)))
    return yield* problem('Expected a web message ID')
  return Number(id)
})
export const webLookup = Effect.fn('Lookup.web')(function* (
  method: LookupMethod,
  p: Schema.JsonObject,
  limit: number,
) {
  const db = yield* MessengerStore
  const query = str(p, 'query').toLowerCase()
  switch (method) {
    case 'channels':
      if (p.server || !'web chat'.includes(query)) return '[]'
      return yield* json([
        { name: 'Web chat', to: 'd' + (yield* destination('web', webPlace)), place: webPlace },
      ])
    case 'participants':
      return yield* json(
        'owner'.includes(query) ? [{ id: 'owner', name: 'Owner', bot: false }] : [],
      )
    case 'history':
      return yield* json(
        yield* webHistory(
          p.before === undefined ? undefined : yield* webId(str(p, 'before')),
          limit,
        ),
      )
    case 'search':
      return yield* json(yield* db.search(query, limit))
    case 'message':
      return yield* json(yield* db.message(yield* webId(str(p, 'message'))))
  }
})

export const webMessenger = Effect.fn('WebMessenger.open')(function* (
  notifyHome: Parameters<typeof sendMessage>[1],
) {
  const services =
    yield* Effect.context<
      Effect.Services<ReturnType<typeof sendMessage> | ReturnType<typeof webLookup>>
    >()
  const bind = Effect.provideContext(services)
  return {
    id: 'web',
    origins: [],
    send: (_target, p) =>
      sendMessage(p, notifyHome).pipe(
        bind,
        Effect.mapError(e => problem(e.message)),
      ),
    lookup: (method, p, _place, limit) =>
      webLookup(method, p, limit).pipe(
        bind,
        Effect.mapError(e => problem(e.message)),
      ),
  } satisfies Messenger
})

export const receiveWebMessage = Effect.fn('WebMessenger.receive')(function* (
  inbox: Queue.Enqueue<Input>,
  p: RequestPayload<'chat.send'>,
) {
  if (!(yield* slots).main) return yield* problem('Configure a main model first')
  const images = p.images ?? []
  yield* validateImages(images)
  const message = String(yield* webMessage(p.text, false, undefined, undefined, images))
  const place = { channel: 'web', thread: null, dm: true }
  const to = yield* destination('web', place)
  const meta = {
    type: 'message',
    messenger: 'web',
    images,
    place,
    message,
    author: { id: 'owner', name: 'Owner', bot: false },
    to,
    where: 'web chat',
    earlier: null,
    quote: null,
    attachments: [],
    missed: [],
    inline: false,
    unaddressed: false,
  } as const
  const text = p.text + images.map(name => '\n[image docs/images/' + name + ']').join('')
  yield* Queue.offer(inbox, { text, kind: 'user', meta })
  return ok
})
