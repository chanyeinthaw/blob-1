/**
 * The background of the extension: it turns what pages say into messages, keeps them until Blob-1 has them, and answers
 * the popup. Everything goes through one queue, so nothing here happens at the same time as something else.
 */
import {
  type AccountStatus,
  BRIDGE_PROTOCOL,
  FromBlob,
  type ToBlob,
} from '@blob-1/contracts/bridge'
import { Clock, Deferred, Effect, Option, Queue, Schema } from 'effect'
import {
  create,
  type Held,
  hold,
  isReady,
  keep,
  learn,
  type News,
  shownRoom,
  statusOf,
} from './accounts.ts'
import type { PageEvent, PopupAsk, View } from './frames.ts'
import type { Service } from './service.ts'
import { type Pairing, type Saved, Store, type Waiting } from './store.ts'

export type Input =
  | Readonly<{ kind: 'page'; event: PageEvent; tab: number | undefined }>
  | Readonly<{ kind: 'popup'; ask: PopupAsk; answer: Deferred.Deferred<View> }>
  | Readonly<{ kind: 'opened' | 'closed'; socket: WebSocket }>
  | Readonly<{ kind: 'heard'; socket: WebSocket; text: string }>
  | Readonly<{ kind: 'tick' }>

/** Chrome ends a background that says nothing for 30 seconds. */
const PING_EVERY = 20_000
const LONGEST_WAIT = 30_000
const AT_ONCE = 50
/** What waits for a Blob-1 that is away for long. The oldest go first. */
const MOST_WAITING = 5000
const PEOPLE_AT_ONCE = 500

const REFUSALS = {
  code: 'This link was used already or is too old',
  token: 'Blob-1 does not know this browser anymore',
  protocol: 'Blob-1 and this extension have different versions. Update the older one.',
} as const

const decodeFrame = Schema.decodeUnknownOption(Schema.fromJsonString(FromBlob))

/** The server and the code in `https://blob.example.com/pair#K7QM-9XRT`. */
function readLink(link: string) {
  const url = URL.canParse(link.trim()) ? new URL(link.trim()) : undefined
  const code = url?.hash.slice(1) ?? ''
  if (url === undefined || !/^https?:$/.test(url.protocol) || code === '') return undefined
  return { server: url.origin, code }
}

const SYSTEMS = new Map<string, string>([
  ['mac', 'Mac'],
  ['win', 'Windows'],
  ['linux', 'Linux'],
  ['cros', 'ChromeOS'],
])

/** What Blob-1 calls this browser, such as `Chromium on Linux`. */
const browserName = Effect.promise(() => chrome.runtime.getPlatformInfo()).pipe(
  Effect.map(({ os }) => {
    const agent = navigator.userAgent
    const browser = agent.includes('Edg/') ? 'Edge' : agent.includes('OPR/') ? 'Opera' : 'Chrome'
    return `${browser} on ${SYSTEMS.get(os) ?? os}`
  }),
)

const openTabs = (services: ReadonlyArray<Service>) =>
  Effect.promise(() => chrome.tabs.query({ url: services.flatMap(service => service.hosts) })).pipe(
    Effect.map(tabs => tabs.filter(tab => URL.canParse(tab.url ?? ''))),
  )

export const runHub = Effect.fn('Hub.run')(function* (
  services: ReadonlyArray<Service>,
  inputs: Queue.Queue<Input>,
) {
  const store = yield* Store
  const saved = yield* store.load
  const accounts = new Map((saved.accounts ?? []).map(account => [account.id, hold(account)]))
  let pairing: Pairing | undefined = saved.pairing ?? undefined
  let pending: { server: string; code: string } | undefined
  let reading = new Set(saved.reading ?? [])
  let outbox: ReadonlyArray<Waiting> = saved.outbox ?? []
  let statuses = new Map<string, AccountStatus>()
  let error: string | null = null

  let socket: WebSocket | undefined
  let isConnected = false
  let retryAt = 0
  let wait = 1000
  let pingedAt = 0
  /** How many of the outbox are on their way, under the number `seq`. */
  let sent = 0
  let seq = 0

  const save = (part: Saved) => store.save(part)
  const saveAccounts = Effect.suspend(() => save({ accounts: [...accounts.values()].map(keep) }))

  const send = (frame: ToBlob) => {
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(frame))
  }

  const sendAccounts = () =>
    send({
      type: 'accounts',
      accounts: [...accounts.values()].flatMap(held =>
        held.me === undefined || !isReady(held)
          ? []
          : [
              {
                id: held.id,
                service: held.service,
                name: held.name,
                url: held.url,
                me: held.me,
                status: statuses.get(held.id) ?? 'no-tab',
              },
            ],
      ),
    })

  /** Sends what waits, one batch of one account at a time, so that it stays in order. */
  const sendMessages = () => {
    const [first] = outbox
    if (!isConnected || sent > 0 || first === undefined) return
    const { account } = first
    const end = outbox.findIndex(item => item.account !== account)
    const batch = outbox.slice(0, Math.min(AT_ONCE, end === -1 ? outbox.length : end))
    sent = batch.length
    seq += 1
    send({ type: 'messages', account, seq, messages: batch.map(item => item.message) })
  }

  const sendRooms = (held: Held) =>
    send({
      type: 'rooms',
      account: held.id,
      rooms: [...held.rooms.keys()].map(id => shownRoom(held, id)),
    })

  const sendPeople = (account: string, people: News['people']) => {
    for (let at = 0; at < people.length; at += PEOPLE_AT_ONCE) {
      send({ type: 'people', account, people: people.slice(at, at + PEOPLE_AT_ONCE) })
    }
  }

  const connect = () => {
    const server = pending?.server ?? pairing?.server
    if (server === undefined || socket !== undefined) return
    const next = new WebSocket(`${server.replace(/^http/, 'ws')}/api/bridges/link`)
    socket = next
    next.addEventListener('open', () => Queue.offerUnsafe(inputs, { kind: 'opened', socket: next }))
    next.addEventListener('close', () =>
      Queue.offerUnsafe(inputs, { kind: 'closed', socket: next }),
    )
    next.addEventListener('message', (event: MessageEvent<string>) =>
      Queue.offerUnsafe(inputs, { kind: 'heard', socket: next, text: event.data }),
    )
  }

  const drop = () => {
    const old = socket
    socket = undefined
    isConnected = false
    sent = 0
    old?.close()
  }

  const forget = Effect.gen(function* () {
    pairing = undefined
    reading = new Set()
    outbox = []
    drop()
    yield* save({ pairing: null, reading: [], outbox: [] })
  })

  const greet = Effect.gen(function* () {
    if (pending !== undefined) {
      const name = yield* browserName
      send({ type: 'pair', protocol: BRIDGE_PROTOCOL, code: pending.code, name })
    } else if (pairing !== undefined) {
      send({ type: 'hello', protocol: BRIDGE_PROTOCOL, token: pairing.token })
    }
  })

  /** Blob-1 let this browser in, and hears of everything anew. */
  const begin = () => {
    isConnected = true
    wait = 1000
    sent = 0
    sendAccounts()
    for (const held of accounts.values()) {
      if (!isReady(held)) continue
      sendPeople(held.id, [...held.people.values()])
      sendRooms(held)
    }
  }

  const hear = Effect.fn('Hub.hear')(function* (frame: FromBlob) {
    switch (frame.type) {
      case 'paired':
        if (pending === undefined) return
        pairing = { server: pending.server, token: frame.token }
        pending = undefined
        error = null
        yield* save({ pairing })
        return
      case 'refused':
        error = REFUSALS[frame.reason]
        if (pending === undefined && frame.reason === 'token') yield* forget
        pending = undefined
        // Trying again cannot help soon.
        wait = LONGEST_WAIT
        return
      case 'reading':
        reading = new Set(frame.on)
        outbox = outbox.filter(item => reading.has(item.account))
        if (!isConnected) begin()
        yield* save({ reading: frame.on, outbox })
        sendMessages()
        return
      case 'ack':
        if (frame.seq !== seq || sent === 0) return
        outbox = outbox.slice(sent)
        sent = 0
        yield* save({ outbox })
        sendMessages()
        return
      case 'pong':
        return
    }
  })

  const refresh = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis
    const tabs = yield* openTabs(services)
    const urls = tabs.map(tab => new URL(tab.url ?? ''))
    const next = new Map<string, AccountStatus>()
    for (const held of accounts.values()) {
      const service = services.find(item => item.id === held.service)
      if (service !== undefined && isReady(held))
        next.set(held.id, statusOf(held, service, urls, now))
    }
    const isSame =
      next.size === statuses.size && [...next].every(([id, status]) => statuses.get(id) === status)
    statuses = next
    if (isSame) return
    sendAccounts()
    const isStuck = [...reading].some(id => next.has(id) && next.get(id) !== 'live')
    yield* Effect.promise(() => chrome.action.setBadgeText({ text: isStuck ? '!' : '' }))
  })

  const publish = (held: Held, news: News) => {
    if (news.isRenamed) sendAccounts()
    if (!isReady(held)) return
    sendPeople(held.id, news.people)
    if (news.isAllRooms) return sendRooms(held)
    for (const change of news.rooms) send({ type: 'room', account: held.id, ...change })
  }

  const takePage = Effect.fn('Hub.takePage')(function* (event: PageEvent, tab: number | undefined) {
    const service = services.find(item => item.id === event.service)
    if (service === undefined) return
    const id = `${event.service}:${event.account}`
    const held = accounts.get(id) ?? create(event.service, event.account)
    accounts.set(id, held)
    const now = yield* Clock.currentTimeMillis
    if (event.kind === 'closed') {
      held.aliveAt = 0
      return
    }
    if (event.kind === 'alive') {
      held.aliveAt = now
      // Chrome would put a tab to sleep that nobody looks at.
      if (tab !== undefined)
        yield* Effect.promise(() => chrome.tabs.update(tab, { autoDiscardable: false }))
      return yield* refresh
    }
    const news = learn(held, service.read(event.data ?? '', held))
    publish(held, news)
    if (news.isRenamed) yield* refresh
    if (news.messages.length > 0) held.lastAt = now
    if (news.messages.length > 0 && reading.has(id)) {
      const added = news.messages.map(message => ({ account: id, message }))
      // What is on its way has to stay in front.
      const rest = [...outbox.slice(sent), ...added].slice(-MOST_WAITING)
      outbox = [...outbox.slice(0, sent), ...rest]
      yield* save({ outbox })
      sendMessages()
    }
    yield* saveAccounts
  })

  const tick = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis
    yield* refresh
    if (socket === undefined && now >= retryAt) connect()
    if (isConnected && now - pingedAt >= PING_EVERY) {
      pingedAt = now
      send({ type: 'ping' })
    }
  })

  const show = (service: string, account: string | undefined) =>
    Effect.gen(function* () {
      const found = services.find(item => item.id === service)
      if (found === undefined) return
      const tabs = yield* openTabs([found])
      const open = tabs.find(tab =>
        found.pages.some(page => (tab.url ?? '').startsWith(page.slice(0, -1))),
      )
      if (open?.id === undefined) {
        yield* Effect.promise(() => chrome.tabs.create({ url: found.open(account) }))
        return
      }
      const id = open.id
      yield* Effect.promise(() => chrome.tabs.update(id, { active: true }))
      // One from before the extension, or before its update, has to load anew to be heard.
      yield* Effect.promise(() => chrome.tabs.reload(id))
    })

  const view = (): View => ({
    server: pairing === undefined ? null : new URL(pairing.server).host,
    isPairing: pending !== undefined,
    isConnected,
    error,
    services: services.map(service => ({
      id: service.id,
      name: service.name,
      accounts: [...accounts.values()].flatMap(held =>
        held.service === service.id && isReady(held)
          ? [
              {
                id: held.id,
                name: held.name,
                on: reading.has(held.id),
                status: statuses.get(held.id) ?? 'no-tab',
                lastAt: held.lastAt,
              },
            ]
          : [],
      ),
    })),
  })

  const doAsk = Effect.fn('Hub.doAsk')(function* (ask: PopupAsk) {
    switch (ask.ask) {
      case 'look':
        return
      case 'pair': {
        const link = readLink(ask.link)
        error = link === undefined ? 'That is not a pairing link' : null
        if (link === undefined) return
        drop()
        pending = link
        connect()
        return
      }
      case 'unpair':
        error = null
        yield* forget
        return
      case 'set':
        send({ type: 'set', account: ask.account, on: ask.on })
        return
      case 'open':
        yield* show(ask.service, ask.account)
    }
  })

  const lose = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis
    if (pending !== undefined && error === null) error = 'Blob-1 cannot be reached there'
    pending = undefined
    drop()
    retryAt = now + wait
    wait = Math.min(wait * 2, LONGEST_WAIT)
  })

  const take = Effect.fn('Hub.take')(function* (input: Input) {
    switch (input.kind) {
      case 'page':
        return yield* takePage(input.event, input.tab)
      case 'popup':
        yield* doAsk(input.ask)
        yield* Deferred.succeed(input.answer, view())
        return
      case 'tick':
        return yield* tick
      case 'opened':
        return input.socket === socket ? yield* greet : undefined
      case 'closed':
        return input.socket === socket ? yield* lose : undefined
      case 'heard': {
        // One that this version does not know is from a newer Blob-1.
        const frame = Option.getOrUndefined(decodeFrame(input.text))
        if (input.socket === socket && frame !== undefined) yield* hear(frame)
      }
    }
  })

  yield* tick
  return yield* Queue.take(inputs).pipe(
    Effect.flatMap(input =>
      // One bad input must not end the rest.
      take(input).pipe(
        Effect.catchCause(cause => Effect.logError('Cannot handle an input', cause)),
      ),
    ),
    Effect.forever,
  )
})
