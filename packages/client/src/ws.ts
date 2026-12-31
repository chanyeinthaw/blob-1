import { Duration, Effect, Fiber, Layer, PubSub, Schema, Stream, SubscriptionRef } from 'effect'
import { FetchHttpClient, HttpClient, HttpClientResponse } from 'effect/http'

import { ApiError, type DataChange, Transport } from './api.ts'
import { socketUrl } from './socketUrl.ts'
import { agreeOn } from './session.ts'
import { ChangeFrame, type PresenceState, ReplyFrame, type RequestFrame } from '@blob-1/contracts'

const decodeServerFrame = Schema.decodeUnknownSync(Schema.Union([ChangeFrame, ReplyFrame]))
const SessionStateReply = Schema.Struct({
  state: Schema.optional(Schema.String),
  protocol: Schema.optional(Schema.Int),
})
/** Whether this is the web app on a home screen or in a dock, not a page in a browser. */
const isInstalled = () => window.matchMedia('(display-mode: standalone)').matches
const PRESENCE_THROTTLE_MS = 15_000

const timeoutFor = ({ type }: RequestFrame): number => {
  if (type === 'backups.run') return 300_000
  if (type === 'files.describe') return 180_000
  return type === 'skills.githubPreview' || type === 'skills.githubImport' ? 130_000 : 20_000
}

type Pending = Readonly<{
  frame: RequestFrame
  resume: (result: Effect.Effect<ReplyFrame, ApiError>) => void
}>

const makeWsTransport = Effect.gen(function* () {
  const http = yield* HttpClient.HttpClient
  const scope = yield* Effect.scope
  const services = yield* Effect.context<never>()
  const runSync = Effect.runSyncWith(services)
  const runFork = Effect.runForkWith(services)

  const connected = yield* SubscriptionRef.make(false)
  const unauthorized = yield* SubscriptionRef.make(false)
  const changes = yield* PubSub.unbounded<DataChange>()
  const pending = new Map<string, Pending>()
  let socket: WebSocket | undefined
  let reconnectFiber: Fiber.Fiber<void, never> | undefined
  let attempts = 0
  let stopped = true
  let everOpened = false
  let needsResync = false
  let lastActiveSentAt = 0

  const setConnected = (value: boolean) => runSync(SubscriptionRef.set(connected, value))
  const setUnauthorized = (value: boolean) => runSync(SubscriptionRef.set(unauthorized, value))

  const cancelReconnect = () => {
    const fiber = reconnectFiber
    reconnectFiber = undefined
    if (fiber !== undefined) {
      runFork(Fiber.interrupt(fiber))
    }
  }

  const sendFrame = (frame: RequestFrame) => {
    if (socket?.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(frame))
    }
  }

  const sendPresence = (state: PresenceState) => {
    if (socket?.readyState !== WebSocket.OPEN) return
    if (state === 'active') lastActiveSentAt = Date.now()
    socket.send(JSON.stringify({ type: 'presence', state }))
  }

  const reportActivity = () => {
    if (document.visibilityState !== 'visible') return
    const now = Date.now()
    if (now - lastActiveSentAt < PRESENCE_THROTTLE_MS) return
    sendPresence('active')
  }

  const reconnectNowIfDisconnected = () => {
    if (stopped) return
    if (socket?.readyState === WebSocket.OPEN || socket?.readyState === WebSocket.CONNECTING) return
    attempts = 0
    cancelReconnect()
    connect()
  }

  const onVisibilityChange = () => {
    if (document.visibilityState === 'visible') {
      reconnectNowIfDisconnected()
      sendPresence('active')
    }
  }

  const onOnline = () => {
    reconnectNowIfDisconnected()
  }

  const onPageHide = () => {
    sendPresence('idle')
  }

  document.addEventListener('visibilitychange', onVisibilityChange)
  window.addEventListener('online', onOnline)
  window.addEventListener('pagehide', onPageHide)
  // Someone who has it open on a phone is there, also while they only read or wait.
  const isPhone = window.matchMedia('(pointer: coarse)').matches
  const attending = isPhone ? window.setInterval(reportActivity, PRESENCE_THROTTLE_MS) : 0
  window.addEventListener('pointerdown', reportActivity, { passive: true })
  window.addEventListener('keydown', reportActivity, { passive: true })
  window.addEventListener('touchstart', reportActivity, { passive: true })
  window.addEventListener('wheel', reportActivity, { passive: true })

  const checkSession = (current: WebSocket) =>
    http.get('/api/session').pipe(
      Effect.provideService(HttpClient.TracerPropagationEnabled, false),
      Effect.flatMap(HttpClientResponse.schemaBodyJson(SessionStateReply)),
      Effect.tap(body =>
        Effect.sync(() => {
          if (stopped || socket !== current) return
          setUnauthorized(body.state !== 'authenticated')
          agreeOn(body.protocol)
        }),
      ),
      Effect.ignore,
    )

  const connect = () => {
    const current = new WebSocket(socketUrl(`/ws?changes=1&app=${isInstalled() ? 'pwa' : 'web'}`))
    socket = current
    let opened = false

    current.addEventListener('open', () => {
      if (stopped || socket !== current) {
        current.close()
        return
      }
      opened = true
      // The server may have been updated while it was away.
      if (everOpened) runFork(Effect.forkIn(checkSession(current), scope))
      if (everOpened || needsResync) {
        needsResync = false
        PubSub.publishUnsafe(changes, { type: 'resync' })
      }
      everOpened = true
      attempts = 0
      setUnauthorized(false)
      setConnected(true)
      sendPresence(document.visibilityState === 'visible' ? 'active' : 'idle')
      for (const { frame } of pending.values()) {
        sendFrame(frame)
      }
    })

    current.addEventListener('message', event => {
      try {
        const frame = decodeServerFrame(JSON.parse(String(event.data)))
        if ('topic' in frame) {
          PubSub.publishUnsafe(changes, frame)
          return
        }
        const request = pending.get(frame.id)
        if (request !== undefined) {
          pending.delete(frame.id)
          request.resume(Effect.succeed(frame))
        }
      } catch {
        current.close()
      }
    })

    current.addEventListener('close', () => {
      if (socket !== current) return
      setConnected(false)
      needsResync = true
      if (opened) {
        for (const request of pending.values()) {
          request.resume(
            Effect.fail(new ApiError({ message: 'Connection lost', connection: true })),
          )
        }
        pending.clear()
      }
      runFork(Effect.forkIn(checkSession(current), scope))
      if (!stopped) {
        const delay = Math.min(1000 * 2 ** attempts, 30_000)
        attempts = Math.min(attempts + 1, 5)
        cancelReconnect()
        reconnectFiber = runSync(
          Effect.sleep(Duration.millis(delay)).pipe(
            Effect.andThen(
              Effect.sync(() => {
                reconnectFiber = undefined
                if (!stopped) connect()
              }),
            ),
            Effect.forkIn(scope),
          ),
        )
      }
    })
  }

  const reconnect = Effect.sync(() => {
    setUnauthorized(false)
    attempts = 0
    cancelReconnect()
    const prev = socket
    socket = undefined
    prev?.close()
    stopped = false
    connect()
  })

  const stop = () => {
    stopped = true
    cancelReconnect()
    const current = socket
    socket = undefined
    current?.close()
    setConnected(false)
    setUnauthorized(false)
    for (const request of pending.values()) {
      request.resume(Effect.fail(new ApiError({ message: 'Connection closed', connection: true })))
    }
    pending.clear()
  }

  const disconnect = Effect.sync(stop)

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('online', onOnline)
      window.removeEventListener('pagehide', onPageHide)
      window.clearInterval(attending)
      window.removeEventListener('pointerdown', reportActivity)
      window.removeEventListener('keydown', reportActivity)
      window.removeEventListener('touchstart', reportActivity)
      window.removeEventListener('wheel', reportActivity)
      stop()
    }),
  )

  const ensureConnected = () => {
    if (stopped) {
      stopped = false
      connect()
    }
  }

  const send = (frame: RequestFrame): Effect.Effect<ReplyFrame, ApiError> =>
    Effect.callback<ReplyFrame, ApiError>(resume => {
      ensureConnected()
      pending.set(frame.id, { frame, resume })
      sendFrame(frame)
      return Effect.sync(() => {
        pending.delete(frame.id)
      })
    }).pipe(
      Effect.timeoutOrElse({
        duration: Duration.millis(timeoutFor(frame)),
        orElse: () => {
          needsResync = true
          return Effect.fail(
            new ApiError({ message: `Request timed out: ${frame.type}`, connection: true }),
          )
        },
      }),
    )

  return Transport.of({
    send,
    reconnect,
    disconnect,
    status: Stream.suspend(() => {
      ensureConnected()
      return SubscriptionRef.changes(connected)
    }),
    unauthorized: SubscriptionRef.changes(unauthorized),
    changes: Stream.fromPubSub(changes),
  })
})

export const wsTransport: Layer.Layer<Transport> = Layer.effect(Transport, makeWsTransport).pipe(
  Layer.provide(FetchHttpClient.layer),
)
