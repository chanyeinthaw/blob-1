import { Clock, Duration, Effect, Ref, Schedule } from 'effect'
import { Extension } from '@blob-1/extensions/sdk'
import type { DiscordCache } from './cache.ts'
import type { ConfigStore } from './config.ts'
import type { MessengerMessage } from '@blob-1/extensions/protocol'
import { inboxXml, inboxReplyXml } from './inboxXml.ts'
import { summarizeInbox, triageInboxBatch } from './decisions.ts'
import { mentionNames } from './mentions.ts'

const quietWindowMs = 2 * 60 * 1000
const maxWaitMs = 5 * 60 * 1000
const pingQuietMs = 15 * 1000
const maxBatchMessages = 25
const maxInboxBatches = 128

type BufferedInboxMessage = typeof MessengerMessage.Type

interface ChannelBuffer {
  readonly channelId: string
  readonly guildId: string
  readonly where: string
  readonly firstAt: number
  lastAt: number
  pinged: boolean
  readonly messages: BufferedInboxMessage[]
}

export interface InboxQueue {
  readonly enqueue: (input: {
    readonly channelId: string
    readonly guildId: string
    readonly where: string
    readonly message: BufferedInboxMessage
  }) => Effect.Effect<void, never, Extension>
  readonly store: (
    channel: string,
    channelName: string,
    message: BufferedInboxMessage,
  ) => Effect.Effect<void, never, Extension>
  readonly run: Effect.Effect<void, never, Extension>
}

const storeObservation = Effect.fn('Discord.storeObservation')(function* (
  channel: string,
  channelName: string,
  msg: BufferedInboxMessage,
) {
  const ext = yield* Extension
  yield* ext.inbox
    .push({
      message: msg.message,
      channel,
      channelName,
      author: msg.author.name,
      bot: msg.author.bot ?? false,
      text: [msg.text, inboxReplyXml(msg)].filter(Boolean).join('\n'),
    })
    .pipe(Effect.catch(error => Effect.logWarning('Discord inbox storage failed', error)))
})

const pingsOwner = (message: BufferedInboxMessage, owner: string | null) =>
  owner !== null &&
  message.author.id !== owner &&
  (message.text.includes(`<@${owner}>`) ||
    message.text.includes(`<@!${owner}>`) ||
    message.quote?.author.id === owner)

export const makeInboxQueue = (configStore: ConfigStore, cache: DiscordCache): InboxQueue => {
  const buffers = new Map<string, ChannelBuffer>()
  const flushing = new Set<string>()
  const tag = mentionNames(cache, true)
  const store = (channel: string, where: string, msg: BufferedInboxMessage) =>
    storeObservation(channel, where, { ...msg, text: tag(msg.text) })

  const enqueue: InboxQueue['enqueue'] = Effect.fn('Discord.enqueueInbox')(function* ({
    channelId,
    guildId,
    where,
    message,
  }) {
    const now = yield* Clock.currentTimeMillis
    const pinged = pingsOwner(message, (yield* Ref.get(configStore.ref)).ownerUserId)
    const existing = buffers.get(channelId)
    if (
      existing
        ? existing.messages.length >= maxBatchMessages
        : buffers.size + flushing.size >= maxInboxBatches
    ) {
      return yield* store(channelId, where, message)
    }
    if (existing) {
      existing.lastAt = now
      existing.pinged ||= pinged
      existing.messages.push(message)
      return
    }
    buffers.set(channelId, {
      channelId,
      guildId,
      where,
      firstAt: now,
      lastAt: now,
      pinged,
      messages: [message],
    })
  })

  const flushChannel = Effect.fn('Discord.flushInboxChannel')(function* (batch: ChannelBuffer) {
    const ext = yield* Extension
    const config = yield* Ref.get(configStore.ref)
    const xml = inboxXml(cache, batch, config.ownerUserId, yield* Clock.currentTimeMillis)
    const shouldWake = batch.pinged || (yield* triageInboxBatch(xml.decision))
    yield* Effect.logInfo('Discord inbox decision', {
      channel: batch.where,
      messages: batch.messages.length,
      decision: shouldWake ? 'WAKE' : 'STORE',
      reason: batch.pinged ? 'owner mentioned or replied to' : 'model',
    })
    if (!shouldWake) {
      for (const msg of batch.messages) {
        yield* store(batch.channelId, batch.where, msg)
      }
      return
    }
    const summary = xml.summaryInput ? yield* summarizeInbox(xml.summaryInput) : ''
    yield* ext.events
      .emit({
        name: 'discord_inbox',
        text: xml.alert(summary),
      })
      .pipe(Effect.ignore)
  })

  const tick = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis
    const ready: ChannelBuffer[] = []
    for (const [channelId, buf] of buffers) {
      if (flushing.has(channelId)) continue
      const quietElapsed = now - buf.lastAt >= (buf.pinged ? pingQuietMs : quietWindowMs)
      const maxWaitElapsed = now - buf.firstAt >= maxWaitMs
      const countReached = buf.messages.length >= maxBatchMessages
      if (quietElapsed || maxWaitElapsed || countReached) {
        buffers.delete(channelId)
        flushing.add(channelId)
        ready.push(buf)
      }
    }
    for (const batch of ready) {
      yield* flushChannel(batch).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            flushing.delete(batch.channelId)
          }),
        ),
        Effect.forkDetach,
      )
    }
  })

  const run = tick.pipe(Effect.repeat(Schedule.spaced(Duration.seconds(5))), Effect.asVoid)

  return { enqueue, store, run }
}
