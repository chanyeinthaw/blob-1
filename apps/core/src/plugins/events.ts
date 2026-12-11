import { Context, Effect, Layer, PubSub, Stream } from 'effect'

export interface PluginChange {
  readonly agentId: string
}

export interface PluginChangeEventsService {
  readonly publish: (agentId: string) => Effect.Effect<void>
  readonly stream: Stream.Stream<PluginChange>
}

export class PluginChangeEvents extends Context.Service<
  PluginChangeEvents,
  PluginChangeEventsService
>()('@blob-1/core/plugins/events/PluginChangeEvents') {}

export const pluginChangeEventsLayer = Layer.effect(
  PluginChangeEvents,
  Effect.gen(function* () {
    const pubsub = yield* PubSub.unbounded<PluginChange>()
    const publish = Effect.fn('PluginChangeEvents.publish')((agentId: string) =>
      PubSub.publish(pubsub, { agentId }).pipe(Effect.asVoid),
    )
    return PluginChangeEvents.of({ publish, stream: Stream.fromPubSub(pubsub) })
  }),
)
