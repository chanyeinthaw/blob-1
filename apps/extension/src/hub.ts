/**
 * The background of the extension: it passes on what Slack's pages say, keeps messages until Blob-1 has them, and
 * answers the popup. Everything goes through one queue, so nothing here happens at the same time as something else.
 */
import { Clock, Deferred, Effect, Option, Queue, Schema } from 'effect'
import { type Saved, Store } from './store.ts'
import {
  FromBlob,
  LINE_PROTOCOL,
  pageFrame,
  PageFrame,
  type PopupAsk,
  RETELL,
  type ToBlob,
  type View,
} from './wire.ts'

export type Input =
  | Readonly<{ kind: 'page'; text: string; tab: number | undefined }>
  | Readonly<{ kind: 'popup'; ask: PopupAsk; answer: Deferred.Deferred<View> }>
  | Readonly<{ kind: 'opened' | 'closed'; socket: WebSocket }>
  | Readonly<{ kind: 'heard'; socket: WebSocket; text: string }>
  | Readonly<{ kind: 'tick' | 'tabs' }>

export const SLACK = 'https://app.slack.com/'

/** Chrome ends a background that says nothing for 30 seconds. */
const TELL_EVERY = 20_000
const LONGEST_WAIT = 30_000
/** What waits for a Blob-1 that is away for long. The oldest go first. */
const MOST_WAITING = 5000

/** What pages say of workspaces that Blob-1 does not read here, so that they can be chosen. */
const ABOUT = new Set(['found', 'account', 'signed-out'])

const REFUSALS = {
  code: 'This link was used already or is too old',
  token: 'Blob-1 does not know this browser anymore',
  protocol: 'Blob-1 and this extension have different versions. Update the older one.',
} as const

const decodeFrame = Schema.decodeUnknownOption(Schema.fromJsonString(FromBlob))
const decodePage = Schema.decodeUnknownOption(Schema.fromJsonString(PageFrame))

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

/** What Blob-1 calls this browser, such as `Chrome on Mac`. */
const browserName = Effect.promise(() => chrome.runtime.getPlatformInfo()).pipe(
  Effect.map(({ os }) => {
    const agent = navigator.userAgent
    const browser = agent.includes('Edg/') ? 'Edge' : agent.includes('OPR/') ? 'Opera' : 'Chrome'
    return `${browser} on ${SYSTEMS.get(os) ?? os}`
  }),
)

const slackTabs = Effect.promise(() => chrome.tabs.query({ url: `${SLACK}*` }))

/** Has every page of Slack say everything again, and loads those that do not hear this version of the extension. */
const retell = slackTabs.pipe(
  Effect.flatMap(tabs =>
    Effect.forEach(
      tabs,
      ({ id, status }) =>
        id === undefined || status === 'loading'
          ? Effect.void
          : Effect.tryPromise(() => chrome.tabs.sendMessage(id, RETELL)).pipe(
              Effect.catch(() => Effect.promise(() => chrome.tabs.reload(id))),
            ),
      { discard: true },
    ),
  ),
)

export const runHub = Effect.fn('Hub.run')(function* (inputs: Queue.Queue<Input>) {
  const store = yield* Store
  const saved = yield* store.load
  let pairing = saved.pairing ?? undefined
  let pending: { server: string; code: string } | undefined
  let reading = new Set(saved.reading ?? [])
  let outbox = saved.outbox ?? []
  let error: string | null = null

  let socket: WebSocket | undefined
  let isConnected = false
  let retryAt = 0
  let wait = 1000
  let toldAt = 0
  /** How many words of pages went over this socket. */
  let said = 0

  const save = (part: Saved) => store.save(part)
  const sendText = (text: string) => {
    if (socket?.readyState === WebSocket.OPEN) socket.send(text)
  }
  const sendPage = (n: number, text: string) => {
    said += 1
    sendText(pageFrame(said, n, text))
  }
  const send = (frame: ToBlob) => sendText(JSON.stringify(frame))

  const connect = () => {
    const server = pending?.server ?? pairing?.server
    if (server === undefined || socket !== undefined) return
    said = 0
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
    old?.close()
  }

  const forget = Effect.gen(function* () {
    pairing = undefined
    reading = new Set()
    outbox = []
    drop()
    yield* save({ pairing: null, reading: [], outbox: [] })
  })

  const tellOpen = Effect.gen(function* () {
    const tabs = yield* slackTabs
    const open = tabs.flatMap(({ url }) => {
      const team = /\/client\/([TE][A-Z0-9]+)/.exec(url ?? '')?.[1]
      return team === undefined ? [] : [`slack:${team}`]
    })
    send({ type: 'open', open: [...new Set(open)].toSorted() })
    toldAt = yield* Clock.currentTimeMillis
  })

  const hear = Effect.fn('Hub.hear')(function* (frame: FromBlob) {
    switch (frame.type) {
      case 'paired':
        if (pending === undefined) return
        pairing = { server: pending.server, token: frame.token }
        pending = undefined
        error = null
        yield* save({ pairing })
        if ((yield* slackTabs).length === 0)
          yield* Effect.promise(() => chrome.tabs.create({ url: `${SLACK}client` }))
        return
      case 'refused':
        error = REFUSALS[frame.reason]
        if (pending === undefined && frame.reason === 'token') yield* forget
        pending = undefined
        // Trying again cannot help soon.
        wait = LONGEST_WAIT
        return
      case 'reading': {
        const isNew = !isConnected
        isConnected = true
        wait = 1000
        reading = new Set(frame.on)
        yield* save({ reading: frame.on })
        yield* tellOpen
        yield* retell
        if (isNew) for (const { n, text } of outbox) sendPage(n, text)
        return
      }
      case 'ack':
        outbox = outbox.filter(({ n }) => n > frame.n)
        yield* save({ outbox })
        return
    }
  })

  const takeMessage = Effect.fn('Hub.takeMessage')(function* (text: string) {
    const n = Math.max((outbox.at(-1)?.n ?? 0) + 1, yield* Clock.currentTimeMillis)
    outbox = [...outbox, { n, text }].slice(-MOST_WAITING)
    yield* save({ outbox })
    if (isConnected) sendPage(n, text)
  })

  const takePage = Effect.fn('Hub.takePage')(function* (text: string, tab: number | undefined) {
    const frame = Option.getOrUndefined(decodePage(text))
    if (frame === undefined) return
    const { type, account } = frame
    if (!ABOUT.has(type) && !reading.has(`slack:${account}`)) return
    if (type === 'message') return yield* takeMessage(text)
    if (type === 'alive' && tab !== undefined)
      // Chrome would put a tab to sleep that nobody looks at.
      yield* Effect.promise(() => chrome.tabs.update(tab, { autoDiscardable: false }))
    if (isConnected) sendPage(0, text)
  })

  const greet = Effect.gen(function* () {
    if (pending !== undefined) {
      const name = yield* browserName
      send({ type: 'pair', protocol: LINE_PROTOCOL, code: pending.code, name })
    } else if (pairing !== undefined)
      send({ type: 'hello', protocol: LINE_PROTOCOL, token: pairing.token })
  })

  const lose = Effect.gen(function* () {
    if (pending !== undefined && error === null) error = 'Blob-1 cannot be reached there'
    pending = undefined
    drop()
    retryAt = (yield* Clock.currentTimeMillis) + wait
    wait = Math.min(wait * 2, LONGEST_WAIT)
  })

  const tick = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis
    if (socket === undefined && now >= retryAt) connect()
    if (isConnected && now - toldAt >= TELL_EVERY) yield* tellOpen
    yield* Effect.promise(() =>
      chrome.action.setBadgeText({ text: pairing !== undefined && error !== null ? '!' : '' }),
    )
  })

  const openSlack = Effect.gen(function* () {
    const id = (yield* slackTabs)[0]?.id
    yield* Effect.promise(() =>
      id === undefined
        ? chrome.tabs.create({ url: `${SLACK}client` })
        : chrome.tabs.update(id, { active: true }),
    )
  })

  const doAsk = Effect.fn('Hub.doAsk')(function* (ask: PopupAsk) {
    switch (ask.ask) {
      case 'look':
        return
      case 'open':
        return yield* openSlack
      case 'unpair':
        error = null
        return yield* forget
      case 'pair': {
        const link = readLink(ask.link)
        error = link === undefined ? 'That is not a pairing link' : null
        if (link === undefined) return
        drop()
        pending = link
        connect()
      }
    }
  })

  const view = (): View => ({
    server: pairing === undefined ? null : new URL(pairing.server).host,
    isPairing: pending !== undefined,
    isConnected,
    error,
  })

  const take = Effect.fn('Hub.take')(function* (input: Input) {
    if ('socket' in input && input.socket !== socket) return
    switch (input.kind) {
      case 'page':
        return yield* takePage(input.text, input.tab)
      case 'popup':
        yield* doAsk(input.ask)
        yield* Deferred.succeed(input.answer, view())
        return
      case 'tick':
        return yield* tick
      case 'tabs':
        return isConnected ? yield* tellOpen : undefined
      case 'opened':
        return yield* greet
      case 'closed':
        return yield* lose
      case 'heard': {
        // One that this version does not know is from a newer Blob-1.
        const frame = Option.getOrUndefined(decodeFrame(input.text))
        if (frame !== undefined) yield* hear(frame)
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
