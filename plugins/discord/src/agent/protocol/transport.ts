import { Effect, Queue, Result, Schema, Stream } from 'effect'
import { RpcClient, RpcServer } from 'effect/rpc'
import type { FromClientEncoded, FromServerEncoded } from 'effect/rpc/RpcMessage'

export type RpcChannel = 'core' | 'plugin'

export const RpcChannelSchema = Schema.Literals(['core', 'plugin'])

const RequestIdSchema = Schema.Union([Schema.String, Schema.Number])

const RequestSchema = Schema.TaggedStruct('Request', {
  id: RequestIdSchema,
  tag: Schema.String,
  payload: Schema.Unknown,
  headers: Schema.Array(Schema.Tuple([Schema.String, Schema.String])),
  isNotification: Schema.optionalKey(Schema.Literal(true)),
  discard: Schema.optionalKey(Schema.Literal(true)),
  traceId: Schema.optionalKey(Schema.String),
  spanId: Schema.optionalKey(Schema.String),
  sampled: Schema.optionalKey(Schema.Boolean),
})

const AckSchema = Schema.TaggedStruct('Ack', { requestId: RequestIdSchema })
const InterruptSchema = Schema.TaggedStruct('Interrupt', {
  requestId: RequestIdSchema,
  interruptors: Schema.optionalKey(Schema.Array(Schema.Number)),
})
const PingSchema = Schema.TaggedStruct('Ping', {})
const EofSchema = Schema.TaggedStruct('Eof', {})

const FromClientSchema = Schema.Union([
  RequestSchema,
  AckSchema,
  InterruptSchema,
  PingSchema,
  EofSchema,
])

const ExitCauseSchema = Schema.Union([
  Schema.TaggedStruct('Fail', { error: Schema.Unknown }),
  Schema.TaggedStruct('Die', { defect: Schema.Unknown }),
  Schema.TaggedStruct('Interrupt', {
    fiberId: Schema.optionalKey(Schema.UndefinedOr(Schema.NullOr(Schema.Number))),
  }),
])

const ExitSchema = Schema.Union([
  Schema.TaggedStruct('Success', { value: Schema.Unknown }),
  Schema.TaggedStruct('Failure', { cause: Schema.Array(ExitCauseSchema) }),
])

const ChunkSchema = Schema.TaggedStruct('Chunk', {
  requestId: RequestIdSchema,
  values: Schema.NonEmptyArray(Schema.Unknown),
})
const ResponseExitSchema = Schema.TaggedStruct('Exit', {
  requestId: RequestIdSchema,
  exit: ExitSchema,
})
const DefectSchema = Schema.TaggedStruct('Defect', { defect: Schema.Unknown })
const PongSchema = Schema.TaggedStruct('Pong', {})
const ClientProtocolErrorSchema = Schema.TaggedStruct('ClientProtocolError', {
  error: Schema.Unknown,
  requestIds: Schema.optionalKey(Schema.Array(RequestIdSchema)),
})

const FromServerSchema = Schema.Union([
  ChunkSchema,
  ResponseExitSchema,
  DefectSchema,
  PongSchema,
  RequestSchema,
  ClientProtocolErrorSchema,
])

export const RpcWireMessageSchema = Schema.Union([
  RequestSchema,
  AckSchema,
  InterruptSchema,
  PingSchema,
  EofSchema,
  ChunkSchema,
  ResponseExitSchema,
  DefectSchema,
  PongSchema,
  ClientProtocolErrorSchema,
])
export type RpcWireMessage = typeof RpcWireMessageSchema.Type

export const WorkerRpcEnvelope = Schema.TaggedStruct('worker-rpc', {
  channel: RpcChannelSchema,
  message: RpcWireMessageSchema,
})
export type WorkerRpcEnvelope = typeof WorkerRpcEnvelope.Type

export const workerRpcEnvelope = (channel: RpcChannel, message: RpcWireMessage) => ({
  _tag: 'worker-rpc',
  channel,
  message,
})

const decodeFromClientResult = Schema.decodeUnknownResult(FromClientSchema)
const decodeFromServerResult = Schema.decodeUnknownResult(FromServerSchema)

const isFromClientEncoded = (input: RpcWireMessage): input is FromClientEncoded =>
  Result.isSuccess(decodeFromClientResult(input))

const isFromServerEncoded = (input: RpcWireMessage): input is FromServerEncoded =>
  Result.isSuccess(decodeFromServerResult(input))

export const decodeFromClientMessage = (input: RpcWireMessage) =>
  isFromClientEncoded(input) ? input : undefined

export const decodeFromServerMessage = (input: RpcWireMessage) =>
  isFromServerEncoded(input) ? input : undefined

export interface RpcConnection {
  readonly incoming: Stream.Stream<RpcWireMessage>
  readonly send: (message: FromClientEncoded | FromServerEncoded) => Effect.Effect<void>
  readonly closed: Effect.Effect<void>
}

const clientId = 0
const connectionClosedDefect: FromServerEncoded = {
  _tag: 'Defect',
  defect: 'RPC connection closed',
}

export const clientProtocol = (connection: RpcConnection) =>
  RpcClient.Protocol.make((write, clientIds) =>
    Effect.gen(function* () {
      yield* connection.incoming.pipe(
        Stream.filterMap(input => {
          const message = decodeFromServerMessage(input)
          return message === undefined ? Result.failVoid : Result.succeed(message)
        }),
        Stream.runForEach(message =>
          Effect.forEach(clientIds, id => write(id, message), { discard: true }),
        ),
        Effect.forkScoped,
      )
      yield* connection.closed.pipe(
        Effect.andThen(
          Effect.forEach(clientIds, id => write(id, connectionClosedDefect), { discard: true }),
        ),
        Effect.forkScoped,
      )
      return {
        send: (_id: number, message: FromClientEncoded) => connection.send(message),
        supportsAck: true,
        supportsTransferables: false,
        codecFor: Schema.toCodecJson,
      }
    }),
  )

export const serverProtocol = (connection: RpcConnection) =>
  RpcServer.Protocol.make(write =>
    Effect.gen(function* () {
      const disconnects = yield* Queue.unbounded<number>()
      yield* connection.incoming.pipe(
        Stream.filterMap(input => {
          const message = decodeFromClientMessage(input)
          return message === undefined ? Result.failVoid : Result.succeed(message)
        }),
        Stream.runForEach(message => write(clientId, message)),
        Effect.forkScoped,
      )
      yield* connection.closed.pipe(
        Effect.andThen(Queue.offer(disconnects, clientId)),
        Effect.forkScoped,
      )
      return {
        disconnects,
        send: (_id: number, message: FromServerEncoded) => connection.send(message),
        end: () => Effect.void,
        clientIds: Effect.succeed(new Set([clientId])),
        initialMessage: Effect.succeedNone,
        supportsAck: true,
        supportsTransferables: false,
        supportsSpanPropagation: true,
        supportsNotifications: true,
        codecFor: Schema.toCodecJson,
      }
    }),
  )
