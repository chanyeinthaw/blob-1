import { Effect, Predicate, type Schema } from 'effect'
import type { RequestPayload } from '@blob-1/contracts'
import { changed, problem, ok } from '@blob-1/shared'
import { appEntry, appDocument, miniApp } from './miniApps.ts'
import { MiniAppHost } from './miniAppHost.ts'
interface WorkspaceFunctions<E, R> {
  readonly list: (extension?: string) => Schema.Json
  readonly invoke: (
    args: Schema.JsonObject,
    caller: { type: 'app'; id: string },
    kind?: 'query' | 'mutation',
  ) => Effect.Effect<Schema.Json, E, R>
}
export function miniAppOperations<E, R>(functions: WorkspaceFunctions<E, R>) {
  const invoke = Effect.fn('MiniApps.invoke')(function* ({
    id,
    method,
    args,
  }: RequestPayload<'extensions.invoke'>) {
    yield* appEntry(id)
    if (method === 'functions.list')
      return functions.list(Predicate.isString(args.extension) ? args.extension : undefined)
    return yield* functions.invoke(args, { type: 'app', id })
  })
  return {
    page: (p: RequestPayload<'extensions.page'>) => appDocument(p.id),
    invoke,
    reload: Effect.fn('Apps.reload')(function* (p: RequestPayload<'extensions.reload'>) {
      const bundle = yield* (yield* MiniAppHost).load(p.id)
      if (!(yield* miniApp(bundle, bundle.name))) return yield* problem('Extension has no Mini App')
      yield* changed('mini-app:' + p.id)
      return ok
    }),
  }
}
