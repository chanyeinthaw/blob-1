import { Effect, Predicate } from 'effect'
import type { MiniAppSurface, RequestPayload } from '@blob-1/contracts'
import { appKv } from '../storage/appKv.ts'
import { changed, problem } from '../shared/services.ts'
import { rpc, ok } from '../web/rpc.ts'
import { readExtension } from './store.ts'
import { appEntry, appDocument, describeApp, miniApp, readManifest } from './miniApps.ts'
import type { FunctionRouter } from './functions.ts'

const enabled = Effect.fn('MiniApps.enabled')(function* (id: string) {
  const row = yield* readExtension(id)
  if (!row.enabled) return yield* problem('Extension stopped: ' + id)
  return row
})
export const resolveMiniApp = Effect.fn('MiniApps.resolve')(function* (ui: MiniAppSurface) {
  const row = yield* enabled(ui.id)
  return yield* describeApp(ui, row.name)
})
export function miniAppRoutes(functions: FunctionRouter) {
  const invoke = Effect.fn('MiniApps.invoke')(function* ({
    id,
    method,
    args,
  }: RequestPayload<'extensions.invoke'>) {
    yield* enabled(id)
    yield* appEntry(id)
    if (method === 'functions.list')
      return functions.list(Predicate.isString(args.extension) ? args.extension : undefined)
    if (method === 'functions.call') return yield* functions.invoke(args, { type: 'app', id })
    return yield* appKv({ ...args, namespace: id, action: method.slice(3) })
  })
  return [
    rpc('extensions.page', p => enabled(p.id).pipe(Effect.andThen(appDocument(p.id)))),
    rpc('extensions.invoke', invoke),
    rpc('extensions.reload', p =>
      Effect.gen(function* () {
        const row = yield* enabled(p.id)
        if (!(yield* miniApp(yield* readManifest(p.id), row.name)))
          return yield* problem('Extension has no Mini App')
        yield* changed('mini-app:' + p.id)
        return ok
      }),
    ),
  ] as const
}
