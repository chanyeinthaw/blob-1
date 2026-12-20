import { Effect, Layer, Stream } from 'effect'

import { ApiError, Transport } from './api.ts'
import type { ReplyFrame, RequestFrame } from '@blob-1/contracts'

export const mockTransport: Layer.Layer<Transport> = Layer.succeed(
  Transport,
  Transport.of({
    send: (frame: RequestFrame): Effect.Effect<ReplyFrame, ApiError> =>
      Effect.fail(new ApiError({ message: `Mock transport does not handle ${frame.type}` })),
    reconnect: Effect.void,
    disconnect: Effect.void,
    status: Stream.make(true),
    unauthorized: Stream.empty,
    changes: Stream.empty,
  }),
)
