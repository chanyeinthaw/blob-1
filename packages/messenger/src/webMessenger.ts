import { Queue, Effect, Schema } from 'effect'
import { Prompt } from 'effect/ai'
import { generate } from '@blob-1/llm'
import { decide } from '@blob-1/llm/decision'
import { slots } from '@blob-1/llm/models'
import { changed, ok, problem } from '@blob-1/shared'
import { MessengerPlace, type RequestPayload, type LookupMethod } from '@blob-1/contracts'
import { type Input, type Target, destination } from './routing.ts'
import { validateImages } from './images.ts'
import { webMessage, webHistory, webThreadHistory, sendMessage } from './web.ts'
import { MessengerStore, type RawWebMessage } from '@blob-1/storage/messenger'
import { json } from '@blob-1/shared/encoding'
import { str } from '@blob-1/shared/arguments'
import type { Messenger, SendContext } from './registry.ts'

const webPlace = { channel: 'web', thread: null, dm: true }
const isPlace = Schema.is(MessengerPlace)

const webId = Effect.fn('Lookup.webId')(function* (id: string) {
  if (!/^\d+$/.test(id) || !Number.isSafeInteger(Number(id)))
    return yield* problem('Expected a web message ID')
  return Number(id)
})

const threadPreview = (text: string, title: string | null, id: number) => {
  const named = title?.trim()
  if (named) return named
  const flat = text.replace(/\s+/g, ' ').trim()
  if (!flat) return 'Thread #' + id
  return flat.length > 60 ? flat.slice(0, 57) + '…' : flat
}

const generateAndSaveTitle = Effect.fn('WebMessenger.generateThreadTitle')(function* (
  starterId: number,
  sourceText: string,
) {
  if (!sourceText.trim() || !(yield* slots).utility) return
  const { output } = yield* generate(
    'utility',
    Prompt.make([
      {
        role: 'system',
        content:
          'Write a short title (max 6 words) for a chat thread that starts with this message. Reply with the title only.',
      },
      { role: 'user', content: sourceText.slice(0, 1500) },
    ]),
  )
  const title = output.text
    .trim()
    .replace(/^["']+|["']+$/g, '')
    .split(/\s+/)
    .slice(0, 6)
    .join(' ')
    .slice(0, 100)
  if (!title) return
  yield* (yield* MessengerStore).setTitle(starterId, title)
  yield* changed('chat')
})

const spawnThreadTitle = Effect.fn('WebMessenger.spawnThreadTitle')(function* (
  starterId: number,
  sourceText: string,
) {
  yield* generateAndSaveTitle(starterId, sourceText).pipe(
    Effect.ignore,
    Effect.forkDetach,
    Effect.asVoid,
  )
})

const resolveStarter = Effect.fn('WebMessenger.starter')(function* (id: number) {
  const db = yield* MessengerStore
  const [row] = yield* db.message(id)
  if (!row || row.home) return yield* problem('Thread message not found')
  if (row.thread_id === null) return row
  const [starter] = yield* db.message(row.thread_id)
  if (!starter || starter.home) return yield* problem('Thread message not found')
  return starter
})

const toQuote = (row: RawWebMessage) => ({
  author: row.bot
    ? { id: 'blob-1', name: 'Blob-1', bot: true }
    : { id: 'owner', name: 'Owner', bot: false },
  message: String(row.id),
  text: row.text,
  attachments: [],
})

const shouldReplyInline = Effect.fn('WebMessenger.shouldReplyInline')(function* (input: {
  readonly beforeId: number
  readonly text: string
  readonly imageCount: number
  readonly quote: ReturnType<typeof toQuote> | null
}) {
  const db = yield* MessengerStore
  const recent = (yield* db.history(input.beforeId, 5)).toReversed()
  const historyLines = recent
    .map(m => `[${m.bot ? 'Blob-1 (bot)' : 'Owner'}]: ${m.text}`)
    .join('\n')
  const quotedLine = input.quote ? `Quoting [${input.quote.author.name}]: ${input.quote.text}` : ''
  const imageSuffix = input.imageCount > 0 ? ` [${input.imageCount} image(s) attached]` : ''
  const state = [
    'Channel: web chat',
    historyLines ? `Recent messages:\n${historyLines}` : 'Recent messages: (none)',
    quotedLine,
    `Message from Owner: ${input.text}${imageSuffix}`,
  ]
    .filter(Boolean)
    .join('\n\n')
  return yield* decide({
    state,
    instructions:
      'Decide whether to reply inline in main web chat or open a reply thread from the message. Choose INLINE for quick things that fit in one or two messages. Choose THREAD for anything that needs sustained back-and-forth or asks to do work, so main chat stays uncluttered. Judge by the work the request implies, not by how short the message is.',
    criteria: [
      {
        label: 'INLINE',
        description:
          'Only needs a quick answer, status check, lookup, reminder, translation, acknowledgement or casual chat.',
      },
      {
        label: 'THREAD',
        description:
          'Asks to do work such as changing code, config or content, pushing or opening a PR, fixing, debugging, investigating, researching, drafting, or explaining at length.',
      },
    ],
  }).pipe(
    Effect.timeout('6 seconds'),
    Effect.tap(res =>
      Effect.logInfo('WebMessenger.shouldReplyInline', {
        choice: res.choice,
        probability: res.probability,
        source: res.source,
      }),
    ),
    Effect.map(res => res.choice === 'INLINE'),
    Effect.tapError(error => Effect.logWarning('WebMessenger.shouldReplyInline failed', error)),
    Effect.orElseSucceed(() => true),
  )
})

const lookupPlace = (place: Schema.Json) => (isPlace(place) ? place : null)

const lookupChannels = Effect.fn('Lookup.webChannels')(function* (
  query: string,
  hasServer: boolean,
  limit: number,
) {
  if (hasServer) return '[]'
  const db = yield* MessengerStore
  const results: Array<{
    readonly name: string
    readonly to: string
    readonly thread: boolean
    readonly place: typeof MessengerPlace.Type
  }> = []
  if ('web chat'.includes(query)) {
    results.push({
      name: 'Web chat',
      to: 'd' + (yield* destination('web', webPlace)),
      thread: false,
      place: webPlace,
    })
  }
  for (const row of yield* db.threads(limit)) {
    const name = threadPreview(row.text, row.title, row.id)
    if (!name.toLowerCase().includes(query)) continue
    const threadPlace = { channel: 'web', thread: String(row.id), dm: true }
    results.push({
      name,
      to: 'd' + (yield* destination('web', threadPlace)),
      thread: true,
      place: threadPlace,
    })
  }
  return yield* json(results)
})

const lookupHistory = Effect.fn('Lookup.webHistory')(function* (
  threadId: number | null,
  beforeRaw: Schema.Json | undefined,
  limit: number,
) {
  const before = beforeRaw === undefined ? undefined : yield* webId(String(beforeRaw))
  return yield* json(
    threadId !== null
      ? yield* webThreadHistory(threadId, before, limit)
      : yield* webHistory(before, limit),
  )
})

export const webLookup = Effect.fn('Lookup.web')(function* (
  method: LookupMethod,
  p: Schema.JsonObject,
  rawPlace: Schema.Json,
  limit: number,
) {
  const db = yield* MessengerStore
  const query = str(p, 'query').toLowerCase()
  const place = lookupPlace(rawPlace)
  const threadId = place?.thread ? yield* webId(place.thread) : null
  switch (method) {
    case 'channels':
      return yield* lookupChannels(query, Boolean(p.server), limit)
    case 'participants':
      return yield* json(
        'owner'.includes(query) ? [{ id: 'owner', name: 'Owner', bot: false }] : [],
      )
    case 'history':
      return yield* lookupHistory(threadId, p.before, limit)
    case 'search':
      return yield* json(
        place === null ? yield* db.search(query, limit) : yield* db.search(query, limit, threadId),
      )
    case 'message':
      return yield* json(yield* db.message(yield* webId(str(p, 'message'))))
  }
})

const sendWeb = Effect.fn('WebMessenger.send')(function* (
  target: Target,
  p: Schema.JsonObject,
  context: SendContext,
) {
  if (target.place.thread) {
    const starter = yield* resolveStarter(yield* webId(target.place.thread))
    const id = yield* sendMessage(p, starter.id)
    if (!starter.title) yield* spawnThreadTitle(starter.id, starter.text)
    return 'Sent m' + id
  }
  if (context.thread) {
    if (!target.original?.message)
      return yield* problem(
        'Use reply (m-token) with thread: true to start a thread from a message',
      )
    const starter = yield* resolveStarter(yield* webId(target.original.message))
    const id = yield* sendMessage(p, starter.id)
    const dest = yield* destination('web', {
      channel: 'web',
      thread: String(starter.id),
      dm: true,
    })
    if (!starter.title) yield* spawnThreadTitle(starter.id, starter.text)
    return 'Sent m' + id + ' in thread d' + dest
  }
  const id = yield* sendMessage(p, null)
  return 'Sent m' + id
})

export const webMessenger = Effect.fn('WebMessenger.open')(function* () {
  const services =
    yield* Effect.context<
      Effect.Services<ReturnType<typeof sendWeb> | ReturnType<typeof webLookup>>
    >()
  const bind = Effect.provideContext(services)
  return {
    id: 'web',
    origins: [],
    send: (target, p, context) =>
      sendWeb(target, p, context).pipe(
        bind,
        Effect.mapError(e => problem(e.message)),
      ),
    lookup: (method, p, place, limit) =>
      webLookup(method, p, place, limit).pipe(
        bind,
        Effect.mapError(e => problem(e.message)),
      ),
  } satisfies Messenger
})

const resolveQuote = Effect.fn('WebMessenger.quote')(function* (quoteId: number | undefined) {
  if (quoteId === undefined) return { quoteId: null, quote: null, markHome: false }
  const db = yield* MessengerStore
  const [quoted] = yield* db.message(quoteId)
  if (!quoted) return yield* problem('Quoted message not found')
  return {
    quoteId: quoted.id,
    markHome: !!quoted.home,
    quote: toQuote(quoted),
  }
})

const resolveThreadContext = Effect.fn('WebMessenger.threadContext')(function* (
  threadId: number | undefined,
) {
  if (threadId === undefined) return { starter: null, existingReplies: 0 }
  const starter = yield* resolveStarter(threadId)
  const [row] = yield* (yield* MessengerStore).threadReplyCount(starter.id)
  return { starter, existingReplies: row?.count ?? 0 }
})

const inboundRouting = Effect.fn('WebMessenger.inboundRouting')(function* (input: {
  readonly starter: RawWebMessage | null
  readonly existingReplies: number
  readonly savedId: number
  readonly text: string
  readonly imageCount: number
  readonly quote: ReturnType<typeof toQuote> | null
}) {
  const { starter, existingReplies } = input
  if (starter) {
    if (!starter.title) yield* spawnThreadTitle(starter.id, starter.text)
    const place = { channel: 'web', thread: String(starter.id), dm: true }
    const where = 'web thread "' + threadPreview(starter.text, starter.title, starter.id) + '"'
    const quote = input.quote ?? (existingReplies === 0 ? toQuote(starter) : null)
    return { place, where, inline: true, quote }
  }
  const inline = yield* shouldReplyInline({
    beforeId: input.savedId,
    text: input.text,
    imageCount: input.imageCount,
    quote: input.quote,
  })
  return { place: webPlace, where: 'web chat', inline, quote: input.quote }
})

export const receiveWebMessage = Effect.fn('WebMessenger.receive')(function* (
  inbox: Queue.Enqueue<Input>,
  p: RequestPayload<'chat.send'>,
) {
  if (!(yield* slots).main) return yield* problem('Configure a main model first')
  const images = p.images ?? []
  yield* validateImages(images)
  const { starter, existingReplies } = yield* resolveThreadContext(p.threadId)
  const resolved = yield* resolveQuote(p.quoteId)
  const savedId = yield* webMessage(p.text, {
    bot: false,
    images,
    quoteId: resolved.quoteId,
    threadId: starter?.id ?? null,
  })
  if (resolved.markHome) yield* changed('inbox')
  const routing = yield* inboundRouting({
    starter,
    existingReplies,
    savedId,
    text: p.text,
    imageCount: images.length,
    quote: resolved.quote,
  })
  const to = yield* destination('web', routing.place)
  const meta = {
    type: 'message',
    messenger: 'web',
    images,
    place: routing.place,
    message: String(savedId),
    author: { id: 'owner', name: 'Owner', bot: false },
    to,
    where: routing.where,
    earlier: null,
    quote: routing.quote,
    attachments: [],
    missed: [],
    inline: routing.inline,
    unaddressed: false,
  } as const
  const text = p.text + images.map(name => '\n[image docs/images/' + name + ']').join('')
  yield* Queue.offer(inbox, { text, kind: 'user', meta })
  return ok
})
