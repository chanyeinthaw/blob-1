import { Effect } from 'effect'
import { Extension, extensionError, type ExtensionError } from '@blob-1/extensions/sdk'
import type { MessengerSend, MessengerTyping } from '@blob-1/extensions/protocol'
import type { DiscordApi, DiscordApiError } from './api.ts'
import type { DiscordCache } from './cache.ts'
import { generateThreadTitle } from './decisions.ts'
import { mentionNames } from './mentions.ts'
import type { DiscordMessage } from './types.ts'

const initialThreadName = (text: string) => {
  const clean = text
    .replace(/<@!?\d+>/g, '')
    .trim()
    .slice(0, 100)
  return clean || 'thread'
}

const removeMention = (mentions: string[], userId: string | undefined) => {
  if (!userId) return
  const idx = mentions.indexOf(userId)
  if (idx !== -1) mentions.splice(idx, 1)
}

const formatContent = (mentions: readonly string[], text: string) => {
  const prefix = mentions.map(id => `<@${id}> `).join('')
  return text ? prefix + text : prefix.trim()
}

const isThreadSend = (req: typeof MessengerSend.Type) =>
  req.reply !== null && !req.place.dm && !req.place.thread && (req.thread === true || !req.inline)

export const makeDelivery = (api: DiscordApi, cache: DiscordCache) => {
  const spawnThreadTitle = (
    parentChannelId: string,
    threadId: string,
    sourceText: string,
  ): Effect.Effect<void, never, Extension> =>
    Effect.gen(function* () {
      const promptText =
        sourceText.trim() ||
        (yield* api.getMessage(parentChannelId, threadId).pipe(
          Effect.map(m => m.content),
          Effect.orElseSucceed(() => ''),
        ))
      if (!promptText.trim()) return
      const title = yield* generateThreadTitle(mentionNames(cache, false)(promptText))
      if (title) yield* api.renameChannel(threadId, title).pipe(Effect.ignore)
    }).pipe(Effect.forkDetach, Effect.asVoid)

  const prepareThreadReply = Effect.fn('Discord.prepareThreadReply')(function* (
    req: typeof MessengerSend.Type,
    mentions: string[],
    first: boolean,
  ) {
    const replyId = req.reply ?? ''
    let createdThread = false
    let sourceText = ''
    if (first) {
      const sourceMsg = yield* api
        .getMessage(req.place.channel, replyId)
        .pipe(Effect.orElseSucceed(() => null))
      sourceText = sourceMsg?.content ?? ''
      createdThread = yield* api
        .createThreadFromMessage(req.place.channel, replyId, initialThreadName(sourceText))
        .pipe(Effect.mapError(e => extensionError(e.message)))
      cache.rememberThread(
        req.place.channel,
        replyId,
        cache.getChannel(req.place.channel)?.guildId ?? null,
      )
    }
    if (!first) removeMention(mentions, req.author)
    else if (req.author && !mentions.includes(req.author)) mentions.unshift(req.author)
    return { targetChannelId: replyId, createdThread, sourceText }
  })

  const recoverMissingThread = Effect.fn('Discord.recoverMissingThread')(function* (
    req: typeof MessengerSend.Type,
    post: (channelId: string) => Effect.Effect<DiscordMessage, DiscordApiError>,
  ) {
    const threadId = req.place.thread
    if (!threadId) return false
    const created = yield* api.createThreadFromMessage(req.place.channel, threadId, 'thread')
    cache.rememberThread(
      req.place.channel,
      threadId,
      cache.getChannel(req.place.channel)?.guildId ?? null,
    )
    yield* post(threadId)
    return created
  })

  const send = Effect.fn('Discord.send')(function* (
    req: typeof MessengerSend.Type,
  ): Effect.fn.Return<void, ExtensionError, Extension> {
    const first = req.first !== false
    const mentions = [...(req.mention ?? [])]
    const threading = isThreadSend(req)
    const prepared = threading
      ? yield* prepareThreadReply(req, mentions, first)
      : {
          targetChannelId: req.place.thread ?? req.place.channel,
          createdThread: false,
          sourceText: '',
        }
    const replyToMessageId = !threading && req.reply ? req.reply : undefined
    if (replyToMessageId && !first) removeMention(mentions, req.author)
    const content = formatContent(mentions, req.text)
    const post = (channelId: string) =>
      api.createMessage({
        channelId,
        content,
        replyToMessageId,
        mentionUserIds: mentions,
        pingRepliedUser: first && replyToMessageId !== undefined,
        files: req.files,
      })

    const recovered = yield* post(prepared.targetChannelId).pipe(
      Effect.as(false),
      Effect.catchIf(
        err => err.code === 10003 && req.place.thread !== null,
        () => recoverMissingThread(req, post),
      ),
      Effect.mapError(e => extensionError(e.message)),
    )

    const threadId = threading ? req.reply : req.place.thread
    if ((prepared.createdThread || recovered) && threadId) {
      yield* spawnThreadTitle(req.place.channel, threadId, prepared.sourceText)
    }
  })

  const typing = Effect.fn('Discord.typing')(function* (
    req: typeof MessengerTyping.Type,
  ): Effect.fn.Return<void, ExtensionError> {
    const channelId = req.place.thread ?? req.place.channel
    yield* api.triggerTyping(channelId).pipe(Effect.mapError(e => extensionError(e.message)))
  })

  return { send, typing }
}
