import { Effect, Layer, PubSub, Schema, Stream, SubscriptionRef } from 'effect'

import { ApiError, type DataChange, Transport } from './api.ts'
import { getDesktopBridge, serverUrl, wsServerUrl } from './serverUrl.ts'
import { ChangeFrame, type PresenceState, ReplyFrame, type RequestFrame } from '@blob-1/contracts'

const decodeServerFrame = Schema.decodeUnknownSync(Schema.Union([ChangeFrame, ReplyFrame]))
const PRESENCE_THROTTLE_MS = 15_000

const functionTimeout = Schema.is(
  Schema.Struct({
    args: Schema.Struct({ timeout: Schema.Finite }),
  }),
)
const timeoutFor = ({ type, payload }: RequestFrame): number => {
  if (type === 'chat.invoke' || type === 'extensions.invoke') {
    const seconds = functionTimeout(payload) ? payload.args.timeout : 300
    return seconds * 1000 + 5000
  }
  return type === 'skills.githubPreview' || type === 'skills.githubImport' ? 130_000 : 20_000
}

type Pending = Readonly<{
  frame: RequestFrame
  resume: (result: Effect.Effect<ReplyFrame, ApiError>) => void
}>

export const wsTransport: Layer.Layer<Transport> = Layer.effect(
  Transport,
  Effect.gen(function* () {
    const connected = yield* SubscriptionRef.make(false)
    const unauthorized = yield* SubscriptionRef.make(false)
    const changes = yield* PubSub.unbounded<DataChange>()
    const pending = new Map<string, Pending>()
    let socket: WebSocket | undefined
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined
    let attempts = 0
    let stopped = true
    let everOpened = false
    let lastActiveSentAt = 0

    const setConnected = (value: boolean) => Effect.runSync(SubscriptionRef.set(connected, value))
    const setUnauthorized = (value: boolean) =>
      Effect.runSync(SubscriptionRef.set(unauthorized, value))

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

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        sendPresence('active')
      }
    }

    const onPageHide = () => {
      sendPresence('idle')
    }

    const desktop = getDesktopBridge()
    const unsubscribeDesktopPresence = desktop?.onPresenceChange(state => sendPresence(state))

    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('pagehide', onPageHide)
    window.addEventListener('pointerdown', reportActivity, { passive: true })
    window.addEventListener('keydown', reportActivity, { passive: true })
    window.addEventListener('touchstart', reportActivity, { passive: true })
    window.addEventListener('wheel', reportActivity, { passive: true })

    const connect = () => {
      const current = new WebSocket(wsServerUrl('/ws?changes=1'))
      socket = current
      let opened = false

      current.addEventListener('open', () => {
        if (stopped || socket !== current) {
          current.close()
          return
        }
        opened = true
        if (everOpened) {
          PubSub.publishUnsafe(changes, { type: 'resync' })
        }
        everOpened = true
        attempts = 0
        setUnauthorized(false)
        setConnected(true)
        if (desktop) {
          void desktop
            .getPresence()
            .then(state => sendPresence(state))
            .catch(() => sendPresence(document.visibilityState === 'visible' ? 'active' : 'idle'))
        } else {
          sendPresence(document.visibilityState === 'visible' ? 'active' : 'idle')
        }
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
        if (opened) {
          for (const request of pending.values()) {
            request.resume(Effect.fail(new ApiError({ message: 'Connection lost' })))
          }
          pending.clear()
        }
        void fetch(serverUrl('/api/session'))
          .then(res => res.json())
          .then((body: { state?: string }) => {
            if (!stopped && socket === current) {
              if (body.state !== 'authenticated') {
                setUnauthorized(true)
              } else {
                setUnauthorized(false)
              }
            }
          })
          .catch(() => {})
        if (!stopped) {
          const delay = Math.min(1000 * 2 ** attempts, 30_000)
          attempts = Math.min(attempts + 1, 5)
          reconnectTimer = setTimeout(connect, delay)
        }
      })
    }

    const reconnect = Effect.sync(() => {
      setUnauthorized(false)
      attempts = 0
      clearTimeout(reconnectTimer)
      reconnectTimer = undefined
      const prev = socket
      socket = undefined
      prev?.close()
      stopped = false
      connect()
    })

    const stop = () => {
      stopped = true
      clearTimeout(reconnectTimer)
      reconnectTimer = undefined
      const current = socket
      socket = undefined
      current?.close()
      setConnected(false)
      setUnauthorized(false)
      for (const request of pending.values()) {
        request.resume(Effect.fail(new ApiError({ message: 'Connection closed' })))
      }
      pending.clear()
    }

    const disconnect = Effect.sync(stop)

    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        unsubscribeDesktopPresence?.()
        document.removeEventListener('visibilitychange', onVisibilityChange)
        window.removeEventListener('pagehide', onPageHide)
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
        const timer = setTimeout(() => {
          if (pending.delete(frame.id)) {
            resume(Effect.fail(new ApiError({ message: `Request timed out: ${frame.type}` })))
          }
        }, timeoutFor(frame))

        pending.set(frame.id, {
          frame,
          resume: result => {
            clearTimeout(timer)
            resume(result)
          },
        })
        sendFrame(frame)
        return Effect.sync(() => {
          clearTimeout(timer)
          pending.delete(frame.id)
        })
      })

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
  }),
)
