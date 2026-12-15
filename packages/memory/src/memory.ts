import {
  Context,
  DateTime,
  Deferred,
  Effect,
  Queue,
  Result,
  Scope,
  Semaphore,
  Stream,
} from 'effect'
import { MemoryStore, type Kind } from '@blob-1/storage/memory'
import { json, escape } from '@blob-1/shared/encoding'
import { problem } from '@blob-1/shared'
import { source, type Meta } from './inputs.ts'
import {
  children,
  context,
  flat,
  order,
  pages,
  redact,
  ref,
  refit,
  render,
  type Part,
  type View,
} from './tree.ts'
import { summarizeNode } from './summarize.ts'
import { read, zoomLeaf } from './store.ts'

interface Built {
  part: Part
  text: string
}
interface Completion {
  part: Part
  outcome: Result.Result<string, Effect.Error<ReturnType<typeof summarizeNode>>>
}
const jobs = 64
export const openMemory = Effect.gen(function* () {
  const storage = yield* MemoryStore
  const scope = yield* Scope.Scope
  const lock = yield* Semaphore.make(1)
  const done = yield* Queue.unbounded<Completion>()
  let signal = yield* Deferred.make<void>()
  const notify = Effect.gen(function* () {
    const prev = signal
    signal = yield* Deferred.make<void>()
    yield* Deferred.succeed(prev, undefined)
  })
  const nodes = new Map<string, string>()
  const ready = new Map<string, Part>()
  const running = new Set<string>()
  const failed = new Map<string, { part: Part; message: string }>()
  const leaves = new Set<number>()
  let chat: View = yield* storage.load('chat'),
    seen: View = yield* storage.load('seen')
  let count = yield* storage.count
  const built = yield* storage.nodes
  for (const p of built) nodes.set(ref(p), p.text)
  for (let i = 0; i < count; i++) if (!nodes.has(ref({ l: 0, i }))) leaves.add(i)
  const queue = (p: Part) => {
    const key = ref(p)
    if (!nodes.has(key) && !running.has(key) && !failed.has(key)) ready.set(key, p)
  }
  const parent = (p: Part) => {
    if (p.l < 63 && nodes.has(ref({ l: p.l, i: p.i % 2 ? p.i - 1 : p.i + 1 })))
      queue({ l: p.l + 1, i: Math.floor(p.i / 2) })
  }
  for (const p of built) parent(p)
  const fit = Effect.fn('Memory.fit')(function* (next: boolean, additional = 0) {
    const nextChat = refit(chat, nodes, count + additional, 128000, next)
    const nextSeen = refit(seen, nodes, leaves.values().next().value ?? count, 32000, next)
    yield* storage.persist('chat', chat, nextChat)
    yield* storage.persist('seen', seen, nextSeen)
    return { chat: nextChat, seen: nextSeen }
  })
  const store = Effect.fn('Memory.store')(function* (items: Built[]) {
    const group = items.map(({ part, text }) => ({ part, text: redact(text) }))
    const result = yield* Effect.result(
      storage.transaction(
        Effect.forEach(
          group,
          ({ part: p, text }) => storage.insertNode(p, text, Buffer.byteLength(text)),
          { discard: true },
        ),
      ),
    )
    if (Result.isFailure(result)) {
      for (const { part } of group) failed.set(ref(part), { part, message: result.failure.message })
      return false
    }
    for (const { part, text } of group) {
      nodes.set(ref(part), text)
      if (!part.l) leaves.delete(part.i)
      parent(part)
    }
    return true
  })
  const input = Effect.fn('Memory.input')(function* (p: Part) {
    if (p.l)
      return children(p)
        .map(half => flat(nodes.get(ref(half)) ?? ''))
        .join('\n')
    const m = yield* read(p.i)
    return m.kind + (m.meta ? ' (' + source(m.meta) + ')' : '') + ': ' + m.text
  })
  const starts = Effect.fn('Memory.starts')(function* () {
    const window: number[] = []
    for (const i of leaves) {
      window.push(i)
      if (window.length === jobs) break
    }
    for (const i of window) queue({ l: 0, i })
    const last = window[jobs - 1] ?? count
    const free: Built[] = []
    for (const part of Array.from(ready.values()).toSorted(order)) {
      if (context(part) > last || running.size >= jobs) break
      ready.delete(ref(part))
      const result = yield* Effect.result(input(part))
      if (Result.isFailure(result)) {
        failed.set(ref(part), { part, message: result.failure.message })
        continue
      }
      const text = result.success
      if (Buffer.byteLength(text) <= 512) free.push({ part, text })
      else {
        running.add(ref(part))
        const view = render(seen, nodes, context(part))
        yield* summarizeNode(part, text, view).pipe(
          Effect.result,
          Effect.flatMap(outcome => Queue.offer(done, { part, outcome })),
          Effect.forkIn(scope),
        )
      }
    }
    return free
  })
  const saveFit = Effect.gen(function* () {
    const saved = yield* Effect.result(storage.transaction(fit(false)))
    if (Result.isSuccess(saved)) ({ chat, seen } = saved.success)
    else yield* Effect.logError(saved.failure)
  })
  const pump = Effect.fn('Memory.pump')(function* (force: boolean) {
    let stored = force
    while (true) {
      const free = yield* starts()
      if (!free.length) break
      if (yield* store(free)) stored = true
    }
    if (stored) yield* saveFit
    yield* notify
  })
  const complete = Effect.fn('Memory.complete')(function* ({ part, outcome }: Completion) {
    running.delete(ref(part))
    if (Result.isFailure(outcome)) failed.set(ref(part), { part, message: outcome.failure.message })
    else yield* store([{ part, text: outcome.success }])
    yield* pump(true)
  }, lock.withPermits(1))
  yield* Stream.fromQueue(done).pipe(Stream.runForEach(complete), Effect.forkScoped)
  const admitHistory = Effect.fn('Memory.admitHistory')(function* (meta?: Meta) {
    if (meta?.type !== 'message' || !meta.ordered || !meta.message) return meta
    const last = yield* storage.cursor(meta.to)
    const newer = (id: string) =>
      !last || id.length > last.length || (id.length === last.length && id > last)
    if (newer(meta.message)) yield* storage.advanceCursor(meta.to, meta.message)
    return { ...meta, missed: (meta.missed ?? []).filter(m => newer(m.message)).slice(-10) }
  })
  const append = Effect.fn('Memory.append')(function* (kind: Kind, value: string, meta?: Meta) {
    const parts = pages(value)
    const first = count
    const date = DateTime.formatIso(yield* DateTime.now).replace(/\.\d+Z$/, 'Z')
    const views = yield* storage.transaction(
      Effect.gen(function* () {
        meta = yield* admitHistory(meta)
        for (const [index, page] of parts.entries()) {
          const encoded = index === 0 && meta ? yield* json(meta) : null
          yield* storage.insertMessage({
            i: first + index,
            kind,
            text: page,
            size: Buffer.byteLength(kind + ': ' + page),
            date,
            more: Number(index + 1 < parts.length),
            meta: encoded,
          })
        }
        return yield* fit(true, parts.length)
      }),
    )
    chat = views.chat
    seen = views.seen
    for (const _ of parts) leaves.add(count++)
    const parked = Array.from(failed.values())
    failed.clear()
    for (const { part } of parked) if (part.l > 0) queue(part)
    yield* pump(false)
    return { first, date, meta }
  }, lock.withPermits(1))
  const settle = Effect.gen(function* () {
    const before = count
    while (true) {
      const wait = yield* lock.withPermits(1)(
        Effect.gen(function* () {
          yield* pump(false)
          for (const [key, entry] of failed) {
            if (entry.part.l === 0 && entry.part.i < before) {
              failed.delete(key)
              yield* notify
              return yield* problem(entry.message)
            }
          }
          return (leaves.values().next().value ?? count) < before ? signal : null
        }),
      )
      if (!wait) return render(chat, nodes)
      yield* Deferred.await(wait)
    }
  })
  const zoom = Effect.fn('Memory.zoom')(function* (id: number, n = 1, at = 0) {
    if (!Number.isInteger(Math.log2(n)) || id < 0 || id % n || id + n > count)
      return yield* problem('Invalid memory span')
    if (n > 1)
      return children({ l: Math.log2(n), i: id / n })
        .map(p => ref(p) + '|' + escape(flat(nodes.get(ref(p)) ?? '(not summarized yet: zoom it)')))
        .join('\n')
    return yield* zoomLeaf(id, at)
  })
  yield* saveFit
  yield* pump(false)
  const bind = Effect.provideService(MemoryStore, storage)
  return {
    append: (...args: Parameters<typeof append>) => bind(append(...args)),
    settle: bind(settle),
    zoom: (...args: Parameters<typeof zoom>) => bind(zoom(...args)),
    date: (id: number) =>
      read(id).pipe(
        bind,
        Effect.map(m => m.date),
      ),
  }
})

export class Memory extends Context.Service<Memory, Effect.Success<typeof openMemory>>()(
  '@blob-1/memory/memory',
) {}
