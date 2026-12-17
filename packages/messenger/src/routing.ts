import { MessengerPlace, MessengerInbound } from '@blob-1/contracts'
import { Effect, Queue, Schema } from 'effect'
import { MessengerStore } from '@blob-1/storage/messenger'
import type { Meta } from '@blob-1/memory/inputs'
import { read } from '@blob-1/memory/store'
import { slots } from '@blob-1/llm/models'
import { problem } from '@blob-1/shared'
import { str } from '@blob-1/shared/arguments'

export interface Input {
  text: string
  kind: 'work' | 'user'
  meta: Meta
  eventId?: number
}
const inbound = Schema.decodeUnknownEffect(MessengerInbound)
export const destination = Effect.fn('Messenger.destination')(function* (
  messenger: string,
  target: typeof MessengerPlace.Type,
) {
  const db = yield* MessengerStore
  const [row] = yield* db.destination({
    messenger,
    channel: target.channel,
    thread: target.thread ?? '',
    dm: Number(target.dm),
  })
  if (!row) return yield* problem('Failed to save destination')
  return row.id
})
export const receiveMessage = Effect.fn('Messenger.receive')(function* (
  id: string,
  inbox: Queue.Enqueue<Input>,
  p: Schema.JsonObject,
) {
  if (!(yield* slots).main) return yield* problem('Configure a main model first')
  const { text, ...fields } = yield* inbound(p)
  if (!text.trim() && !fields.attachments?.length)
    return yield* problem('Supply text or attachments')
  const to = yield* destination(id, fields.place)
  const delivered = [fields.message, ...(fields.missed ?? []).map(m => m.message)]
  yield* (yield* MessengerStore).forgetInbox('extension:' + id, delivered)
  yield* Queue.offer(inbox, {
    kind: 'user',
    text,
    meta: { ...fields, type: 'message', messenger: id, to },
  })
  return { queued: true, to: 'd' + to }
})
const address = Effect.fn('Messenger.address')(function* (p: Schema.JsonObject) {
  if ((p.reply === undefined) === (p.to === undefined))
    return yield* problem('Supply exactly one of reply or to')
  if (p.reply !== undefined) {
    const reply = str(p, 'reply')
    if (!/^m\d+$/.test(reply)) return yield* problem('Expected reply m<number>')
    const { meta } = yield* read(Number(reply.slice(1)))
    if (meta?.type !== 'message') return yield* problem('Reply token is not a message')
    return { id: meta.to, original: meta }
  }
  const to = str(p, 'to')
  if (!/^d\d+$/.test(to)) return yield* problem('Expected to d<number> or home')
  return { id: Number(to.slice(1)), original: undefined }
})
export const resolveTarget = Effect.fn('Messenger.resolve')(function* (p: Schema.JsonObject) {
  const { id, original } = yield* address(p)
  const db = yield* MessengerStore
  const [row] = yield* db.resolve(id)
  if (!row || (original && original.messenger !== row.messenger))
    return yield* problem('Unknown conversation')
  return {
    messenger: row.messenger,
    place: { channel: row.channel, thread: row.thread || null, dm: !!row.dm },
    original,
  }
})
export type Target = Effect.Success<ReturnType<typeof resolveTarget>>
