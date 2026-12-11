import { WebApiRpc, type RequestPayload, type RequestType } from '@blob-1/contracts'
import {
  Duration,
  Effect,
  Predicate,
  type Fiber,
  Layer,
  PubSub,
  Schedule,
  Schema,
  Stream,
  SubscriptionRef,
} from 'effect'
import { RpcClient, RpcSerialization } from 'effect/rpc'
import type { FromClientEncoded, FromServerEncoded } from 'effect/rpc/RpcMessage'
import { RpcClientError } from 'effect/rpc/RpcClientError'
import { SocketCloseError } from 'effect/socket/Socket'

import {
  ApiError,
  type DataEvent,
  Transport,
  rpcRequest,
  rpcRequesters,
  toApiError,
} from './api.ts'

const ignoreServerResponse = () => Effect.void

const RequestIdSchema = Schema.Union([Schema.String, Schema.Number])

const ExitCauseSchema = Schema.Union([
  Schema.TaggedStruct('Fail', { error: Schema.Unknown }),
  Schema.TaggedStruct('Die', { defect: Schema.Unknown }),
  Schema.TaggedStruct('Interrupt', {
    fiberId: Schema.UndefinedOr(Schema.NullOr(Schema.Number)).pipe(
      Schema.withDecodingDefaultTypeKey(Effect.undefined),
    ),
  }),
])

const ExitSchema = Schema.Union([
  Schema.TaggedStruct('Success', { value: Schema.Unknown }),
  Schema.TaggedStruct('Failure', { cause: Schema.Array(ExitCauseSchema) }),
])

const ServerFrameSchema = Schema.Union([
  Schema.TaggedStruct('Chunk', {
    requestId: RequestIdSchema,
    values: Schema.NonEmptyArray(Schema.Unknown),
  }),
  Schema.TaggedStruct('Exit', { requestId: RequestIdSchema, exit: ExitSchema }),
  Schema.TaggedStruct('Defect', { defect: Schema.Unknown }),
  Schema.TaggedStruct('Pong', {}),
])

const decodeServerFrame = Schema.decodeUnknownSync(ServerFrameSchema)

interface ActiveRequest {
  readonly clientId: number
  readonly encoded: string | Uint8Array
  sent: boolean
}

const socketCloseError = (code: number, reason: string | undefined) =>
  new RpcClientError({
    reason: new SocketCloseError(
      reason === undefined || reason === '' ? { code } : { code, closeReason: reason },
    ),
  })

const socketPayload = (encoded: string | Uint8Array) => {
  if (Predicate.isString(encoded)) return encoded
  const copy = new Uint8Array(new ArrayBuffer(encoded.byteLength))
  copy.set(encoded)
  return copy
}

export const wsTransport: Layer.Layer<Transport> = Layer.effect(
  Transport,
  Effect.gen(function* () {
    const connected = yield* SubscriptionRef.make(false)
    const unauthorized = yield* SubscriptionRef.make(false)
    const events = yield* PubSub.unbounded<DataEvent>()
    const services = yield* Effect.context()
    const runFork = Effect.runForkWith(services)
    const runSync = Effect.runSyncWith(services)
    const serialization = RpcSerialization.json
    const parser = serialization.makeUnsafe()
    const active = new Map<string | number, ActiveRequest>()
    let writeResponse: (clientId: number, response: FromServerEncoded) => Effect.Effect<void> =
      ignoreServerResponse
    let clientIds: ReadonlySet<number> = new Set()
    let socket: WebSocket | undefined
    let reconnectFiber: Fiber.Fiber<void> | undefined
    let pingFiber: Fiber.Fiber<never> | undefined
    let attempts = 0
    let stopped = true
    let everOpened = false
    let unauthorizedError: RpcClientError | undefined

    const setConnected = (value: boolean) => runSync(SubscriptionRef.set(connected, value))
    const setUnauthorized = (value: boolean) => runSync(SubscriptionRef.set(unauthorized, value))

    const writeOpen = (encoded: string | Uint8Array) => {
      if (socket?.readyState === WebSocket.OPEN) socket.send(socketPayload(encoded))
    }

    const writeRequest = (request: ActiveRequest) => {
      if (socket?.readyState !== WebSocket.OPEN) return
      socket.send(socketPayload(request.encoded))
      request.sent = true
    }

    const terminateRequests = (error: RpcClientError, includeUnsent: boolean) => {
      const requestIdsByClient = new Map<number, Array<string | number>>()
      for (const [requestId, request] of active) {
        if (!includeUnsent && !request.sent) continue
        active.delete(requestId)
        const requestIds = requestIdsByClient.get(request.clientId)
        if (requestIds === undefined) requestIdsByClient.set(request.clientId, [requestId])
        else requestIds.push(requestId)
      }
      return Array.from(requestIdsByClient, ([clientId, requestIds]) =>
        writeResponse(clientId, { _tag: 'ClientProtocolError', error, requestIds }),
      )
    }

    const deliver = (effects: ReadonlyArray<Effect.Effect<void>>) => {
      if (effects.length > 0) runFork(Effect.forEach(effects, effect => effect, { discard: true }))
    }

    const broadcast = (response: FromServerEncoded) =>
      Effect.forEach(Array.from(clientIds), clientId => writeResponse(clientId, response), {
        discard: true,
      })

    const connect = () => {
      const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
      const current = new WebSocket(`${protocol}//${location.host}/ws`)
      socket = current

      current.addEventListener('open', () => {
        if (stopped || socket !== current) {
          current.close()
          return
        }
        if (everOpened) PubSub.publishUnsafe(events, { type: 'resync' })
        everOpened = true
        attempts = 0
        unauthorizedError = undefined
        setUnauthorized(false)
        setConnected(true)
        pingFiber?.interruptUnsafe()
        pingFiber = runFork(
          Effect.suspend(() => {
            if (socket?.readyState === WebSocket.OPEN) {
              const encoded = parser.encode({ _tag: 'Ping' as const })
              if (encoded !== undefined) writeOpen(encoded)
            }
            return Effect.void
          }).pipe(Effect.delay(Duration.seconds(5)), Effect.forever),
        )
        for (const request of active.values()) writeRequest(request)
      })

      current.addEventListener('message', event => {
        try {
          if (!Predicate.isString(event.data)) return
          const responses = parser.decode(event.data)
          const effects: Array<Effect.Effect<void>> = []
          for (const input of responses) {
            const response = decodeServerFrame(input)
            if (response._tag === 'Pong') continue
            if ('requestId' in response) {
              const request = active.get(response.requestId)
              if (response._tag === 'Exit') active.delete(response.requestId)
              effects.push(
                request === undefined
                  ? broadcast(response)
                  : writeResponse(request.clientId, response),
              )
            } else {
              effects.push(broadcast(response))
            }
          }
          deliver(effects)
        } catch {
          current.close()
        }
      })

      current.addEventListener('close', event => {
        if (socket !== current) return
        pingFiber?.interruptUnsafe()
        pingFiber = undefined
        setConnected(false)
        const error = socketCloseError(event.code, event.reason)
        if (event.code === 4401) {
          unauthorizedError = error
          setUnauthorized(true)
          deliver(terminateRequests(error, true))
          return
        }
        deliver(terminateRequests(error, false))
        if (!stopped) {
          const delay = Math.min(1000 * 2 ** attempts, 30000)
          attempts = Math.min(attempts + 1, 5)
          reconnectFiber = runFork(
            Effect.sleep(Duration.millis(delay)).pipe(Effect.andThen(Effect.sync(connect))),
          )
        }
      })
    }

    const sendControl = (request: FromClientEncoded) =>
      Effect.suspend(() => {
        const encoded = parser.encode(request)
        if (encoded !== undefined) writeOpen(encoded)
        return Effect.void
      })

    const send = (clientId: number, request: FromClientEncoded) => {
      if (request._tag === 'Interrupt') active.delete(request.requestId)
      if (request._tag !== 'Request') return sendControl(request)
      return Effect.suspend(() => {
        if (unauthorizedError !== undefined) return Effect.fail(unauthorizedError)
        const encoded = parser.encode(request)
        if (encoded === undefined) return Effect.void
        const activeRequest = { clientId, encoded, sent: false }
        active.set(request.id, activeRequest)
        writeRequest(activeRequest)
        return Effect.void
      })
    }

    const protocol = yield* RpcClient.Protocol.make((write, ids) => {
      writeResponse = write
      clientIds = ids
      return Effect.succeed({
        send,
        supportsAck: true,
        supportsTransferables: false,
        codecFor: serialization.codecFor,
      })
    })

    const client = yield* RpcClient.make(WebApiRpc).pipe(
      Effect.provideService(RpcClient.Protocol, protocol),
    )

    const stop = () => {
      stopped = true
      reconnectFiber?.interruptUnsafe()
      reconnectFiber = undefined
      pingFiber?.interruptUnsafe()
      pingFiber = undefined
      const current = socket
      socket = undefined
      current?.close()
      setConnected(false)
      setUnauthorized(false)
      deliver(terminateRequests(socketCloseError(1000, undefined), true))
    }

    yield* Effect.addFinalizer(() => Effect.sync(stop))
    stopped = false
    connect()

    const requesters = rpcRequesters(client)

    const retrySubscription = Schedule.spaced(Duration.seconds(1)).pipe(
      Schedule.while(() => unauthorizedError === undefined),
    )
    const subscription = client['events.subscribe']({}).pipe(
      Stream.retry(retrySubscription),
      Stream.catch(() => Stream.empty),
    )
    yield* subscription.pipe(
      Stream.runForEach(frame => PubSub.publish(events, frame)),
      Effect.forkScoped,
    )

    return Transport.of({
      request: Effect.fn('Transport.request')(
        <K extends RequestType>(type: K, payload: RequestPayload<K>) =>
          rpcRequest(requesters, type, payload).pipe(
            Effect.mapError(toApiError),
            Effect.timeoutOrElse({
              duration: Duration.seconds(15),
              orElse: () => Effect.fail(new ApiError({ message: 'Request timed out' })),
            }),
          ),
      ),
      status: SubscriptionRef.changes(connected),
      unauthorized: SubscriptionRef.changes(unauthorized).pipe(Stream.filter(Boolean)),
      events: Stream.fromPubSub(events),
    })
  }),
)
