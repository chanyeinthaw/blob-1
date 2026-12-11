import { Context, Effect, Layer, Option, Queue, Ref, Semaphore } from 'effect'

import type { Meta } from '../memory/types.ts'
import type { StoreError } from '../store/errors.ts'
import type { TurnOrigin } from '../toolkit/Tool.ts'
import { PendingEvents } from './PendingEvents.ts'

export interface InboxEntry {
  readonly origin: TurnOrigin
  readonly meta?: Meta
  readonly text: string
}

export interface AgentInboxService {
  readonly deliver: (agentId: string, entry: InboxEntry) => Effect.Effect<void, StoreError>
  readonly take: (agentId: string) => Effect.Effect<InboxEntry>
  readonly poll: (agentId: string) => Effect.Effect<Option.Option<InboxEntry>>
}

export class AgentInbox extends Context.Service<AgentInbox, AgentInboxService>()(
  '@blob-1/core/loops/AgentInbox',
) {
  static readonly layer = Layer.effect(
    AgentInbox,
    Effect.gen(function* () {
      const pendingEvents = yield* PendingEvents
      const queues = yield* Ref.make<ReadonlyMap<string, Queue.Queue<InboxEntry>>>(new Map())
      const lock = yield* Semaphore.make(1)

      const queueFor = Effect.fnUntraced(function* (agentId: string) {
        return yield* lock.withPermit(
          Effect.gen(function* () {
            const existing = (yield* Ref.get(queues)).get(agentId)
            if (existing !== undefined) return existing
            const created = yield* Queue.unbounded<InboxEntry>()
            yield* Ref.update(queues, current => new Map(current).set(agentId, created))
            return created
          }),
        )
      })

      const deliver = Effect.fn('AgentInbox.deliver')(function* (
        agentId: string,
        entry: InboxEntry,
      ) {
        if (entry.meta?.type === 'event') {
          yield* pendingEvents.enqueue({
            agentId,
            source: entry.meta.source,
            name: entry.meta.name,
            forToken: entry.meta.for_message,
            payload: entry.text,
          })
          return
        }
        yield* Queue.offer(yield* queueFor(agentId), entry)
      })

      const take = Effect.fn('AgentInbox.take')(function* (agentId: string) {
        const queue = yield* queueFor(agentId)
        return yield* Queue.take(queue)
      })

      const poll = Effect.fn('AgentInbox.poll')(function* (agentId: string) {
        const queue = yield* queueFor(agentId)
        return yield* Queue.poll(queue)
      })

      return AgentInbox.of({ deliver, take, poll })
    }),
  )
}
