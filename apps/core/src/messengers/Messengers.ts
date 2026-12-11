import { BunFileSystem, BunPath } from '@effect/platform-bun'
import {
  Clock,
  Context,
  Effect,
  Fiber,
  FiberSet,
  FileSystem,
  Layer,
  Path,
  Result,
  Schema,
} from 'effect'
import { SqlClient } from 'effect/sql'

import type { InboundMessageInput, Outbound, Mark, Place, Target } from '@blob-1/plugin-protocol'

import { AgentInbox } from '../loops/AgentInbox.ts'
import type { MemoryStoreError } from '../memory/store.ts'
import { MemoryStore } from '../memory/store.ts'
import type { Meta } from '../memory/types.ts'
import type { Tool, ToolContext } from '../toolkit/Tool.ts'
import { ToolError } from '../toolkit/Tool.ts'
import { storeError } from '../store/errors.ts'
import type { StoreError } from '../store/errors.ts'
import { readOutboundFiles } from './attachments.ts'
import { renderChannels, renderHistory, renderParticipants, renderSearch } from './rendering.ts'
import { lookupSpecs, reactSpec, renameThreadSpec, sendSpec } from './specs.ts'
import { MessengersError } from './types.ts'
import type { Messenger, MessengersFailure } from './types.ts'

const SEND_LIMIT = 300
const MAX_SEND_FILES = 10
const LIVE_LIMIT_MS = 600_000
const LIVE_TICK_MS = 8_000
const THREAD_TITLE_PROMPT =
  'Write a short title (max 6 words) for a chat thread that starts with this message. Reply with the title only.'

const optionalString = Schema.optionalKey(Schema.String)

const SendArguments = Schema.Struct({
  text: optionalString,
  reply: optionalString,
  to: optionalString,
  mention: Schema.optionalKey(Schema.Array(Schema.String)),
  thread: Schema.optionalKey(Schema.Boolean),
  files: Schema.optionalKey(Schema.Array(Schema.String)),
})

const ReactArguments = Schema.Struct({
  reply: Schema.String,
  emoji: Schema.String,
  remove: Schema.optionalKey(Schema.Boolean),
})

const RenameThreadArguments = Schema.Struct({
  to: optionalString,
  reply: optionalString,
  name: Schema.String,
})

const LookupArguments = Schema.Struct({
  link: optionalString,
  message: optionalString,
  to: optionalString,
  messenger: optionalString,
  server: optionalString,
  query: optionalString,
  channel: Schema.optionalKey(Schema.Boolean),
  before: optionalString,
  limit: Schema.optionalKey(Schema.Natural),
})

const decodeSendArguments = Schema.decodeUnknownEffect(Schema.fromJsonString(SendArguments))
const decodeReactArguments = Schema.decodeUnknownEffect(Schema.fromJsonString(ReactArguments))
const decodeRenameArguments = Schema.decodeUnknownEffect(
  Schema.fromJsonString(RenameThreadArguments),
)
const decodeLookupArguments = Schema.decodeUnknownEffect(Schema.fromJsonString(LookupArguments))

const error = (message: string) => new MessengersError({ message })

const schemaError = (cause: Schema.SchemaError) => error(cause.message)

const parseToken = (value: string, prefix: 'd' | 'm') => {
  if (!value.startsWith(prefix)) return undefined
  const digits = value.slice(prefix.length)
  if (!/^\d+$/.test(digits)) return undefined
  const parsed = Number(digits)
  return Number.isSafeInteger(parsed) ? parsed : undefined
}

const characterCount = (text: string) => [...text].length

const memoryAttachment = (attachment: InboundMessageInput['attachments'][number]) => ({
  name: attachment.name,
  content_type: attachment.contentType,
  size: attachment.size,
  url: attachment.url,
})

const memoryQuote = (quote: NonNullable<InboundMessageInput['quote']>) => ({
  message: quote.message,
  author: quote.author,
  text: quote.text,
  attachments: quote.attachments.map(memoryAttachment),
})

const memoryMissed = (message: InboundMessageInput['missed'][number]) => ({
  message: message.message,
  author: message.author,
  date: message.date,
  text: message.text,
  attachments: message.attachments.map(memoryAttachment),
})

interface SendInput {
  readonly text: string
  readonly reply: string | undefined
  readonly to: string | undefined
  readonly mention: ReadonlyArray<string>
  readonly thread: boolean
  readonly files: ReadonlyArray<string>
}

interface Destination {
  readonly messenger: string
  readonly place: Place
}

interface LiveEntry {
  readonly id: number
  readonly fiber: Fiber.Fiber<void, never>
}

interface AgentState {
  readonly messengers: Map<string, Messenger>
  readonly answered: Set<number>
  readonly moved: Set<number>
  readonly threaded: Set<number>
  readonly pendingThreads: Set<number>
  readonly live: Map<number, LiveEntry>
}

interface Home {
  readonly messenger: string
  readonly target: string
}

interface LiveTyping {
  readonly to: number
  readonly pulse: number
}

export interface MessengersConfig {
  readonly expandSendShares?: (
    argumentsJson: string,
  ) => Effect.Effect<string, { readonly message: string }>
  readonly generate?: (
    prompt: string,
    input: string,
  ) => Effect.Effect<string, { readonly message: string }>
  readonly isDirectChannel?: (
    messenger: string,
    channel: string,
  ) => Effect.Effect<boolean, { readonly message: string }>
}

export type MessengersOperationError = MessengersFailure | MemoryStoreError | StoreError

export interface MessengersService {
  readonly register: (
    agentId: string,
    name: string,
    messenger: Messenger,
  ) => Effect.Effect<void, MessengersError>
  readonly unregister: (agentId: string, name: string) => Effect.Effect<void>
  readonly deliverInbound: (
    agentId: string,
    messengerName: string,
    input: InboundMessageInput,
  ) => Effect.Effect<void, MessengersError | StoreError | MessengersFailure>
  readonly send: (
    agentId: string,
    argumentsJson: string,
    workspace: string,
  ) => Effect.Effect<string, MessengersOperationError>
  readonly react: (
    agentId: string,
    argumentsJson: string,
  ) => Effect.Effect<string, MessengersOperationError>
  readonly renameThread: (
    agentId: string,
    argumentsJson: string,
  ) => Effect.Effect<string, MessengersOperationError>
  readonly lookup: (
    agentId: string,
    name: string,
    argumentsJson: string,
  ) => Effect.Effect<string, MessengersOperationError>
  readonly homes: (agentId: string) => Effect.Effect<ReadonlyArray<Home>, StoreError>
  readonly setHome: (
    agentId: string,
    messenger: string,
    target: string | null,
  ) => Effect.Effect<void, StoreError>
  readonly hasHome: (agentId: string) => Effect.Effect<boolean, StoreError>
  readonly place: (
    agentId: string,
    id: number,
  ) => Effect.Effect<Destination | undefined, StoreError>
  readonly mark: (
    agentId: string,
    reply: string,
    add: ReadonlyArray<Mark>,
    remove: ReadonlyArray<Mark>,
  ) => Effect.Effect<void, MessengersOperationError>
  readonly liveFor: (
    agentId: string,
    reply: string,
  ) => Effect.Effect<LiveTyping | undefined, MessengersOperationError>
  readonly settle: (agentId: string, to: number, pulse: number) => Effect.Effect<void>
  readonly endTurn: (agentId: string) => Effect.Effect<void>
  readonly quiet: (agentId: string) => Effect.Effect<void>
  readonly chatTools: ReadonlyArray<Tool>
  readonly lookupTools: ReadonlyArray<Tool>
}

export class Messengers extends Context.Service<Messengers, MessengersService>()(
  '@blob-1/core/messengers/Messengers',
) {
  static readonly layer = (config: MessengersConfig) =>
    Layer.effect(Messengers, makeMessengers(config)).pipe(
      Layer.provide(MemoryStore.layer),
      Layer.provide(BunFileSystem.layer),
      Layer.provide(BunPath.layer),
    )
}

const asToolError = (cause: { readonly message: string }) =>
  new ToolError({ message: cause.message })

const toolOutput = (content: string) => ({ content })

const makeRun =
  (run: (args: string, context: ToolContext) => Effect.Effect<string, MessengersOperationError>) =>
  (args: string, context: ToolContext) =>
    run(args, context).pipe(Effect.map(toolOutput), Effect.mapError(asToolError))

const makeMessengers = Effect.fn('Messengers.make')(function* (config: MessengersConfig) {
  const sql = yield* SqlClient.SqlClient
  const memoryStore = yield* MemoryStore
  const fs = yield* FileSystem.FileSystem
  const paths = yield* Path.Path
  const inbox = yield* AgentInbox
  const fibers = yield* FiberSet.make<void, never>()
  const states = new Map<string, AgentState>()
  let nextLiveId = 0

  const stateFor = (agentId: string) => {
    const existing = states.get(agentId)
    if (existing !== undefined) return existing
    const created: AgentState = {
      messengers: new Map(),
      answered: new Set(),
      moved: new Set(),
      threaded: new Set(),
      pendingThreads: new Set(),
      live: new Map(),
    }
    states.set(agentId, created)
    return created
  }

  const find = (agentId: string, name: string) => stateFor(agentId).messengers.get(name)

  const requireMessenger = Effect.fnUntraced(function* (agentId: string, name: string) {
    const messenger = find(agentId, name)
    if (messenger === undefined) {
      return yield* error(`unknown messenger: ${name}`)
    }
    return messenger
  })

  interface DestinationRow {
    readonly id: number
    readonly messenger: string
    readonly channel: string
    readonly thread: string
    readonly dm: number
  }

  const destinationRow = (row: DestinationRow) => ({
    messenger: row.messenger,
    place: {
      channel: row.channel,
      thread: row.thread === '' ? null : row.thread,
      dm: row.dm === 1,
    },
  })

  const ensureDestination = Effect.fn('Messengers.ensureDestination')(function* (
    agentId: string,
    messenger: string,
    place: Place,
  ) {
    const thread = place.thread ?? ''
    return yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const existing = yield* sql<{ readonly id: number }>`
              SELECT id
              FROM destinations
              WHERE agent_id = ${agentId}
                AND messenger = ${messenger}
                AND channel = ${place.channel}
                AND thread = ${thread}
            `
          const existingRow = existing[0]
          if (existingRow !== undefined) return existingRow.id
          const nextRows = yield* sql<{ readonly id: number }>`
              SELECT COALESCE(MAX(id), 0) + 1 AS id
              FROM destinations
              WHERE agent_id = ${agentId}
            `
          const next = nextRows[0]
          if (next === undefined) {
            return yield* storeError('Messengers.ensureDestination')(
              new Error('destination id query returned no row'),
            )
          }
          yield* sql`
              INSERT INTO destinations (agent_id, id, messenger, channel, thread, dm)
              VALUES (
                ${agentId},
                ${next.id},
                ${messenger},
                ${place.channel},
                ${thread},
                ${place.dm ? 1 : 0}
              )
            `
          return next.id
        }),
      )
      .pipe(Effect.mapError(storeError('Messengers.ensureDestination')))
  })

  const placeById = Effect.fn('Messengers.place')(function* (agentId: string, id: number) {
    const rows = yield* sql<DestinationRow>`
        SELECT id, messenger, channel, thread, dm
        FROM destinations
        WHERE agent_id = ${agentId} AND id = ${id}
      `.pipe(Effect.mapError(storeError('Messengers.place')))
    const row = rows[0]
    return row === undefined ? undefined : destinationRow(row)
  })

  const placeId = Effect.fn('Messengers.placeId')(function* (
    agentId: string,
    messenger: string,
    place: Place,
  ) {
    const rows = yield* sql<DestinationRow>`
        SELECT id, messenger, channel, thread, dm
        FROM destinations
        WHERE agent_id = ${agentId} AND messenger = ${messenger}
      `.pipe(Effect.mapError(storeError('Messengers.placeId')))
    let exact: number | undefined
    let threadAsChannel: number | undefined
    for (const row of rows) {
      const thread = row.thread === '' ? null : row.thread
      if (exact === undefined && row.channel === place.channel && thread === place.thread) {
        exact = row.id
      }
      if (threadAsChannel === undefined && row.thread === place.channel) {
        threadAsChannel = row.id
      }
    }
    return threadAsChannel ?? exact
  })

  const readHomes = Effect.fn('Messengers.homes')(function* (agentId: string) {
    return yield* sql<Home>`
        SELECT messenger, target
        FROM homes
        WHERE agent_id = ${agentId}
        ORDER BY messenger
      `.pipe(Effect.mapError(storeError('Messengers.homes')))
  })

  const directChannel = Effect.fnUntraced(function* (messenger: string, channel: string) {
    const check = config.isDirectChannel
    if (check === undefined) return false
    return yield* check(messenger, channel).pipe(Effect.mapError(cause => error(cause.message)))
  })

  const memoryMessage = (agentId: string, id: number) => memoryStore.message(agentId, id)

  const memoryMessageMeta = Effect.fnUntraced(function* (agentId: string, reply: string) {
    const id = parseToken(reply, 'm')
    if (id === undefined) return yield* error('invalid token')
    const row = yield* memoryMessage(agentId, id)
    if (row === undefined) return yield* error('unknown message')
    const meta = row.meta
    if (meta?.type !== 'message') {
      return yield* error('message has no messenger metadata')
    }
    return { id, text: row.text, meta }
  })

  const resolveUrl = Effect.fnUntraced(function* (agentId: string, value: string, missing: string) {
    const state = stateFor(agentId)
    for (const [name, messenger] of state.messengers) {
      const resolved = yield* messenger.resolve(value)
      if (resolved != null) {
        return { name, place: resolved.place, message: resolved.message }
      }
    }
    return yield* error(missing)
  })

  const resolvePlace = Effect.fnUntraced(function* (
    agentId: string,
    value: string,
    channel: boolean,
  ) {
    const id = parseToken(value, 'd')
    let resolved: Destination
    if (id !== undefined) {
      const destination = yield* placeById(agentId, id)
      if (destination === undefined) return yield* error('unknown destination')
      resolved = destination
    } else {
      if (channel) return yield* error('channel only applies to d destination tokens')
      const url = yield* resolveUrl(agentId, value, 'unknown destination')
      resolved = { messenger: url.name, place: url.place }
    }
    const place = channel ? { ...resolved.place, thread: null } : { ...resolved.place }
    return { name: resolved.messenger, place }
  })

  const stopLive = Effect.fnUntraced(function* (state: AgentState, destination: number) {
    const live = state.live.get(destination)
    if (live !== undefined) {
      state.live.delete(destination)
      yield* Fiber.interrupt(live.fiber)
    }
  })

  const startLive = Effect.fnUntraced(function* (
    agentId: string,
    messengerName: string,
    to: number,
    place: Place,
  ) {
    const messenger = yield* requireMessenger(agentId, messengerName)
    const state = stateFor(agentId)
    const pulse = Effect.gen(function* () {
      const start = yield* Clock.monotonicTimeNanos
      const deadline = start + BigInt(LIVE_LIMIT_MS) * 1_000_000n
      for (;;) {
        const now = yield* Clock.monotonicTimeNanos
        if (now >= deadline) break
        yield* messenger.typing(place).pipe(Effect.catch(cause => Effect.logError(cause.message)))
        yield* Effect.sleep(LIVE_TICK_MS)
      }
    })
    const fiber = yield* FiberSet.run(fibers, pulse)
    const id = nextLiveId + 1
    nextLiveId = id
    const previous = state.live.get(to)
    if (previous !== undefined) yield* Fiber.interrupt(previous.fiber)
    state.live.set(to, { id, fiber })
    return id
  })

  const register = Effect.fn('Messengers.register')(function* (
    agentId: string,
    name: string,
    messenger: Messenger,
  ) {
    const state = stateFor(agentId)
    if (state.messengers.has(name)) {
      return yield* error(`messenger already registered: ${name}`)
    }
    state.messengers.set(name, messenger)
  })

  const unregister = (agentId: string, name: string) =>
    Effect.sync(() => stateFor(agentId).messengers.delete(name))

  const deliverInbound = Effect.fn('Messengers.deliverInbound')(function* (
    agentId: string,
    messengerName: string,
    input: InboundMessageInput,
  ) {
    yield* requireMessenger(agentId, messengerName)
    const state = stateFor(agentId)
    const inline = messengerName === 'web' ? true : (input.inline ?? false)
    const pendingThread = !inline && input.place.thread === null && !input.place.dm
    const destinationPlace = pendingThread
      ? { channel: input.place.channel, thread: input.message, dm: false }
      : input.place
    const to = yield* ensureDestination(agentId, messengerName, destinationPlace)
    if (pendingThread) state.pendingThreads.add(to)
    else if (input.place.thread !== null) state.pendingThreads.delete(to)
    yield* startLive(agentId, messengerName, to, destinationPlace)
    const meta: Meta = {
      type: 'message',
      messenger: messengerName,
      place: input.place,
      message: input.message,
      author: input.author,
      to,
      inline,
      unaddressed: !input.addressed,
      location: input.location,
      earlier: input.earlier,
      quote: input.quote === null ? null : memoryQuote(input.quote),
      attachments: input.attachments.map(memoryAttachment),
      missed: input.missed.map(memoryMissed),
      gap_open: input.gapOpen ?? false,
    }
    yield* inbox.deliver(agentId, {
      origin: messengerName === 'web' ? 'web' : 'messenger',
      meta,
      text: input.text,
    })
  })

  const forkThreadTitle = Effect.fnUntraced(function* (
    messenger: Messenger,
    title: { readonly place: Place; readonly prompt: string | null },
  ) {
    if (config.generate === undefined) return
    const generate = config.generate
    const work = Effect.gen(function* () {
      let prompt = title.prompt
      if (prompt === null) {
        const thread = title.place.thread
        if (thread === null) return
        const source = { channel: title.place.channel, thread: null, dm: false }
        prompt = (yield* messenger.message(source, thread)).text
      }
      const generated = yield* generate(THREAD_TITLE_PROMPT, prompt)
      const words = generated
        .trim()
        .replace(/^["']+|["']+$/g, '')
        .split(/\s+/)
        .filter(word => word !== '')
        .slice(0, 6)
      const name = [...words.join(' ')].slice(0, 100).join('')
      if (name !== '') yield* messenger.renameThread(title.place, name)
    }).pipe(Effect.catch(cause => Effect.logError(cause.message)))
    yield* FiberSet.run(fibers, work)
  })

  // oxlint-disable-next-line eslint/complexity -- The reply/target state machine mirrors Rust's send rules; splitting it would obscure the port.
  const sendOne = Effect.fn('Messengers.sendOne')(function* (
    agentId: string,
    args: SendInput,
    workspace: string,
  ) {
    if (args.text === '' && args.files.length === 0) {
      return yield* error('text or files must be non-empty')
    }
    if (characterCount(args.text) > SEND_LIMIT) {
      return yield* error(
        `text exceeds ${SEND_LIMIT} characters; shorten or split into several sends`,
      )
    }
    if (args.files.length > MAX_SEND_FILES) {
      return yield* error(`at most ${MAX_SEND_FILES} files can be attached per send`)
    }

    const state = stateFor(agentId)
    let answering: number | undefined
    let titlePrompt: { readonly place: Place; readonly prompt: string | null } | undefined
    let threading = false
    let name: string
    let target: Target
    let destination: number | undefined
    let urlThread = false

    if (args.reply !== undefined && args.to === undefined) {
      const resolved = yield* memoryMessageMeta(agentId, args.reply)
      answering = resolved.id
      const meta = resolved.meta
      const firstAnswer = !state.answered.has(resolved.id)
      const moved = state.moved.has(resolved.id)
      const forcedDirect =
        !meta.place.dm &&
        meta.place.thread === null &&
        (yield* directChannel(meta.messenger, meta.place.channel))
      const thread = forcedDirect ? false : !meta.inline || args.thread || moved
      threading = thread && !meta.place.dm && meta.place.thread === null
      const first = threading ? !state.threaded.has(resolved.id) : firstAnswer
      if ((first || meta.inline) && thread && !meta.place.dm && meta.place.thread === null) {
        let prompt = resolved.text
        if (meta.quote !== null) prompt += `\n${meta.quote.text}`
        titlePrompt = {
          place: { channel: meta.place.channel, thread: meta.message, dm: false },
          prompt,
        }
      }
      name = meta.messenger
      target = {
        kind: 'reply',
        place: meta.place,
        message: meta.message,
        author: meta.author.id,
        first,
        thread,
      }
      destination = meta.to
    } else if (args.reply === undefined && args.to !== undefined) {
      const resolved = yield* resolvePlace(agentId, args.to, false)
      name = resolved.name
      const tokenId = parseToken(args.to, 'd')
      let toId: number | undefined
      if (tokenId !== undefined) {
        toId = tokenId
      } else {
        toId = yield* placeId(agentId, name, resolved.place)
        if (toId !== undefined) {
          const stored = yield* placeById(agentId, toId)
          urlThread = stored?.place.thread !== null && stored?.place.thread !== undefined
        }
      }
      const forcedDirect =
        !resolved.place.dm &&
        resolved.place.thread !== null &&
        (yield* directChannel(name, resolved.place.channel))
      const isPending =
        toId !== undefined && resolved.place.thread !== null && state.pendingThreads.has(toId)
      const createThread = !forcedDirect
      const fallbackParent = forcedDirect && isPending
      if (resolved.place.thread !== null && !resolved.place.dm && createThread) {
        titlePrompt = { place: resolved.place, prompt: null }
      }
      target = {
        kind: 'to',
        place: resolved.place,
        createThread,
        fallbackParent,
      }
      destination = toId
    } else {
      return yield* error('exactly one of reply or to is required')
    }

    const messenger = yield* requireMessenger(agentId, name)
    const files =
      args.files.length === 0
        ? []
        : yield* readOutboundFiles(workspace, args.files).pipe(
            Effect.provideService(FileSystem.FileSystem, fs),
            Effect.provideService(Path.Path, paths),
          )
    const outbound: Outbound = {
      target,
      text: args.text,
      mention: [...args.mention],
      files,
    }
    const sent = yield* messenger.send(outbound)
    if (destination !== undefined && (sent.createdThread || sent.usedThread || urlThread)) {
      state.pendingThreads.delete(destination)
    }
    if (sent.createdThread && titlePrompt !== undefined) {
      yield* forkThreadTitle(messenger, titlePrompt)
    }
    if (answering !== undefined) {
      if (threading) state.threaded.add(answering)
      if (args.thread && threading) state.moved.add(answering)
      state.answered.add(answering)
    }
    if (destination !== undefined) yield* stopLive(state, destination)
    return 'sent'
  })

  const sendHome = Effect.fn('Messengers.sendHome')(function* (
    agentId: string,
    args: SendInput,
    workspace: string,
  ) {
    const homes = yield* readHomes(agentId)
    if (homes.length === 0) return yield* error('no home is set')
    const sent: Array<string> = []
    const failed: Array<string> = []
    for (const { messenger: messengerName, target: homeTarget } of homes) {
      const result = yield* Effect.gen(function* () {
        const messenger = yield* requireMessenger(agentId, messengerName)
        const place = homeTarget.startsWith('dm:')
          ? yield* messenger.direct(homeTarget.slice(3))
          : { channel: homeTarget, thread: null, dm: false }
        const id = yield* ensureDestination(agentId, messengerName, place)
        return yield* sendOne(agentId, { ...args, to: `d${id}` }, workspace)
      }).pipe(Effect.result)
      if (Result.isFailure(result)) failed.push(`${messengerName}: ${result.failure.message}`)
      else sent.push(messengerName)
    }
    if (sent.length === 0) return yield* error(`home send failed: ${failed.join('; ')}`)
    if (failed.length === 0) return `sent to ${sent.join(', ')}`
    return `sent to ${sent.join(', ')}; failed: ${failed.join('; ')}`
  })

  const send = Effect.fn('Messengers.send')(function* (
    agentId: string,
    argumentsJson: string,
    workspace: string,
  ) {
    const expanded =
      config.expandSendShares === undefined
        ? argumentsJson
        : yield* config
            .expandSendShares(argumentsJson)
            .pipe(Effect.mapError(cause => error(cause.message)))
    const decoded = yield* decodeSendArguments(expanded).pipe(Effect.mapError(schemaError))
    const args: SendInput = {
      text: decoded.text ?? '',
      reply: decoded.reply,
      to: decoded.to,
      mention: decoded.mention ?? [],
      thread: decoded.thread ?? false,
      files: decoded.files ?? [],
    }
    if (args.reply === undefined && args.to === 'home') {
      return yield* sendHome(agentId, args, workspace)
    }
    return yield* sendOne(agentId, args, workspace)
  })

  const react = Effect.fn('Messengers.react')(function* (agentId: string, argumentsJson: string) {
    const args = yield* decodeReactArguments(argumentsJson).pipe(Effect.mapError(schemaError))
    const resolved = yield* memoryMessageMeta(agentId, args.reply)
    const messenger = yield* requireMessenger(agentId, resolved.meta.messenger)
    yield* messenger.react(
      resolved.meta.place,
      resolved.meta.message,
      { kind: 'emoji', emoji: args.emoji },
      args.remove ?? false,
    )
    return 'ok'
  })

  const replyThreadTarget = Effect.fnUntraced(function* (agentId: string, reply: string) {
    const resolved = yield* memoryMessageMeta(agentId, reply)
    const state = stateFor(agentId)
    const destination = yield* placeById(agentId, resolved.meta.to)
    if (destination === undefined) return yield* error('unknown destination')
    const moved = state.moved.has(resolved.id)
    const threaded = state.threaded.has(resolved.id)
    const place = { ...destination.place }
    if (moved || threaded) place.thread = resolved.meta.message
    return { messenger: resolved.meta.messenger, place }
  })

  const renameThread = Effect.fn('Messengers.renameThread')(function* (
    agentId: string,
    argumentsJson: string,
  ) {
    const args = yield* decodeRenameArguments(argumentsJson).pipe(Effect.mapError(schemaError))
    const threadName = args.name.trim()
    if (threadName === '' || characterCount(threadName) > 100) {
      return yield* error('name must be 1-100 characters')
    }
    let messengerName: string
    let place: Place
    let isUrl = false
    if (args.to !== undefined && args.reply === undefined) {
      isUrl = parseToken(args.to, 'd') === undefined
      const resolved = yield* resolvePlace(agentId, args.to, false)
      messengerName = resolved.name
      place = resolved.place
    } else if (args.to === undefined && args.reply !== undefined) {
      const resolved = yield* replyThreadTarget(agentId, args.reply)
      messengerName = resolved.messenger
      place = resolved.place
    } else {
      return yield* error('exactly one of to or reply is required')
    }
    const messenger = yield* requireMessenger(agentId, messengerName)
    let threadPlace = place
    if (threadPlace.thread === null) {
      if (!isUrl) return yield* error('destination is not a thread')
      const resolved = messenger.resolveThread
        ? yield* messenger.resolveThread(threadPlace)
        : undefined
      if (resolved === undefined) return yield* error('destination is not a thread')
      threadPlace = resolved
    }
    yield* messenger.renameThread(threadPlace, threadName)
    return 'ok'
  })

  const scope = Effect.fnUntraced(function* (agentId: string, args: typeof LookupArguments.Type) {
    if (args.to !== undefined && args.messenger === undefined) {
      const resolved = yield* resolvePlace(agentId, args.to, args.channel ?? false)
      return { name: resolved.name, scope: { kind: 'place' as const, place: resolved.place } }
    }
    if (args.to === undefined && args.messenger !== undefined) {
      return { name: args.messenger, scope: { kind: 'messenger' as const } }
    }
    return yield* error('exactly one of to or messenger is required')
  })

  const lookupMessenger = Effect.fnUntraced(function* (
    agentId: string,
    requested: string | undefined,
  ) {
    if (requested !== undefined) return yield* requireMessenger(agentId, requested)
    const state = stateFor(agentId)
    if (state.messengers.size === 1) {
      const only = state.messengers.values().next().value
      if (only !== undefined) return only
    }
    const discord = state.messengers.get('discord')
    if (discord !== undefined) return discord
    return yield* error('messenger is required when several are configured')
  })

  // oxlint-disable-next-line eslint/complexity -- The five lookup tools share one dispatcher and keep Rust's argument validation order.
  const lookup = Effect.fn('Messengers.lookup')(function* (
    agentId: string,
    name: string,
    argumentsJson: string,
  ) {
    const args = yield* decodeLookupArguments(argumentsJson).pipe(Effect.mapError(schemaError))
    const limit = args.limit ?? 20
    if (limit < 1 || limit > 50) return yield* error('limit must be between 1 and 50')

    if (name === 'message') {
      let messenger: Messenger
      let place: Place
      let message: string
      if (args.link !== undefined && args.to === undefined && args.message === undefined) {
        const resolved = yield* Effect.gen(function* () {
          const state = stateFor(agentId)
          for (const [messengerName, candidate] of state.messengers) {
            const parsed = yield* candidate.resolve(args.link ?? '')
            if (parsed?.message !== undefined) {
              return { messengerName, messenger: candidate, parsed }
            }
          }
          return yield* error('not a message link')
        })
        messenger = resolved.messenger
        place = resolved.parsed.place
        message = resolved.parsed.message ?? ''
      } else if (args.link === undefined && args.to !== undefined && args.message !== undefined) {
        const resolved = yield* resolvePlace(agentId, args.to, args.channel ?? false)
        messenger = yield* requireMessenger(agentId, resolved.name)
        place = resolved.place
        message = args.message
      } else {
        return yield* error('exactly one of link or to plus message is required')
      }
      const fetched = yield* messenger.message(place, message)
      return renderHistory([fetched])
    }

    if (name === 'history') {
      if (args.to === undefined) return yield* error('to is required')
      const resolved = yield* resolvePlace(agentId, args.to, args.channel ?? false)
      const messenger = yield* requireMessenger(agentId, resolved.name)
      return renderHistory(yield* messenger.history(resolved.place, args.before, limit))
    }

    if (name === 'search') {
      const resolved = yield* scope(agentId, args)
      if (args.query === undefined) return yield* error('query is required')
      const messenger = yield* requireMessenger(agentId, resolved.name)
      return renderSearch(yield* messenger.search(resolved.scope, args.query, limit))
    }

    if (name === 'participants') {
      const resolved = yield* scope(agentId, args)
      const messenger = yield* requireMessenger(agentId, resolved.name)
      return renderParticipants(yield* messenger.participants(resolved.scope, args.query))
    }

    if (name === 'channels') {
      const messenger = yield* lookupMessenger(agentId, args.messenger)
      return renderChannels(yield* messenger.channels(args.server, args.query))
    }

    return yield* error(`unknown tool: ${name}`)
  })

  const homes = (agentId: string) => readHomes(agentId)

  const setHome = Effect.fn('Messengers.setHome')(
    function* (agentId: string, messenger: string, target: string | null) {
      if (target === null) {
        yield* sql`
            DELETE FROM homes
            WHERE agent_id = ${agentId} AND messenger = ${messenger}
          `
        return
      }
      yield* sql`
          INSERT INTO homes (agent_id, messenger, target)
          VALUES (${agentId}, ${messenger}, ${target})
          ON CONFLICT(agent_id, messenger) DO UPDATE SET target = excluded.target
        `
    },
    Effect.mapError(storeError('Messengers.setHome')),
  )

  const hasHome = (agentId: string) =>
    readHomes(agentId).pipe(
      Effect.map(rows => rows.some(row => stateFor(agentId).messengers.has(row.messenger))),
    )

  const mark = Effect.fn('Messengers.mark')(function* (
    agentId: string,
    reply: string,
    add: ReadonlyArray<Mark>,
    remove: ReadonlyArray<Mark>,
  ) {
    const resolved = yield* memoryMessageMeta(agentId, reply)
    const messenger = yield* requireMessenger(agentId, resolved.meta.messenger)
    for (const markValue of remove) {
      yield* messenger.react(
        resolved.meta.place,
        resolved.meta.message,
        { kind: 'mark', mark: markValue },
        true,
      )
    }
    for (const markValue of add) {
      yield* messenger.react(
        resolved.meta.place,
        resolved.meta.message,
        { kind: 'mark', mark: markValue },
        false,
      )
    }
  })

  const liveFor = Effect.fn('Messengers.liveFor')(function* (agentId: string, reply: string) {
    const id = parseToken(reply, 'm')
    if (id === undefined) return yield* error('invalid token')
    const row = yield* memoryMessage(agentId, id)
    if (row === undefined) return yield* error('unknown message')
    const meta = row.meta
    if (meta?.type !== 'message') return undefined
    const state = stateFor(agentId)
    const destination = yield* placeById(agentId, meta.to)
    if (destination === undefined) return yield* error('unknown destination')
    const place = { ...destination.place }
    if (state.moved.has(id)) place.thread = meta.message
    const pulse = yield* startLive(agentId, meta.messenger, meta.to, place)
    return { to: meta.to, pulse } satisfies LiveTyping
  })

  const settle = Effect.fn('Messengers.settle')(function* (
    agentId: string,
    to: number,
    pulse: number,
  ) {
    const state = stateFor(agentId)
    const live = state.live.get(to)
    if (live?.id === pulse) {
      state.live.delete(to)
      yield* Fiber.interrupt(live.fiber)
    }
  })

  const endTurn = (agentId: string) => Effect.sync(() => stateFor(agentId).answered.clear())

  const quiet = Effect.fn('Messengers.quiet')(function* (agentId: string) {
    const state = stateFor(agentId)
    const entries = [...state.live.values()]
    state.live.clear()
    for (const entry of entries) yield* Fiber.interrupt(entry.fiber)
  })

  const chatTools: ReadonlyArray<Tool> = [
    {
      spec: sendSpec,
      scopes: ['chat'],
      run: makeRun((args, context) => send(context.agentId, args, context.workspace)),
    },
    {
      spec: reactSpec,
      scopes: ['chat'],
      run: makeRun((args, context) => react(context.agentId, args)),
    },
    {
      spec: renameThreadSpec,
      scopes: ['chat'],
      run: makeRun((args, context) => renameThread(context.agentId, args)),
    },
  ]

  const lookupTools: ReadonlyArray<Tool> = lookupSpecs.map(spec => ({
    spec,
    scopes: ['task'],
    run: makeRun((args, context) => lookup(context.agentId, spec.name, args)),
  }))

  return Messengers.of({
    register,
    unregister,
    deliverInbound,
    send,
    react,
    renameThread,
    lookup,
    homes,
    setHome,
    hasHome,
    place: placeById,
    mark,
    liveFor,
    settle,
    endTurn,
    quiet,
    chatTools,
    lookupTools,
  })
})
