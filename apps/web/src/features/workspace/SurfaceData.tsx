import { request } from '@blob-1/client/api'
import type { RequestPayload } from '@blob-1/contracts'
import { useAtomValue, useAtomSuspense } from '@effect/atom-react'
import {
  createStreamingParser,
  Renderer,
  useTriggerAction,
  useRendererQuery,
  type Library,
  type OpenUIError,
} from '@openuidev/react-lang'
import { Effect, Schema, Option } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { useMemo, useState, useEffect, useRef } from 'react'
import { AppRuntime, changeCountAtom } from '~/lib/runtime'

const read = new Set(['query', 'kv.get', 'kv.list'])
const write = new Set(['mutation', 'kv.set', 'kv.delete'])
const decodeArgs = Schema.decodeUnknownEffect(Schema.JsonObject)
type Method = RequestPayload<'chat.invoke'>['method']

function bindings(content: string, library: Library) {
  if (content.includes(']]>')) return
  const parser = createStreamingParser(library.toJSONSchema(), library.root)
  const program = parser.set(content, true)
  const queries = program.queryStatements
  if (queries.some(q => q.toolAST?.k !== 'Str' || !read.has(q.toolAST.v))) return
  if (program.mutationStatements.some(m => m.toolAST?.k !== 'Str' || !write.has(m.toolAST.v)))
    return
  return {
    kv: queries
      .filter(q => q.toolAST?.k === 'Str' && q.toolAST.v !== 'query')
      .map(q => q.statementId),
    functions: queries
      .filter(q => q.toolAST?.k === 'Str' && q.toolAST.v === 'query')
      .map(q => q.statementId),
  }
}
interface RefreshProps {
  readonly topic: string
  readonly queries: readonly string[]
}
function Refresh({ topic, queries }: RefreshProps) {
  const trigger = useTriggerAction()
  const count = useAtomValue(changeCountAtom(topic))
  const last = useRef(0)
  useEffect(() => {
    if (!AsyncResult.isSuccess(count) || count.value <= last.current) return
    last.current = count.value
    void trigger('', undefined, {
      steps: queries.map(statementId => ({ type: 'run', refType: 'query', statementId })),
    })
  }, [count, trigger, queries])
  return null
}
// Live queries retain their last result; only show loading before the first result.
function InitialQueryLoading() {
  const { isLoading, errors } = useRendererQuery()
  const [settled, setSettled] = useState(false)
  if (!settled && !isLoading && errors.length === 0) setSettled(true)
  return !settled && isLoading && errors.length === 0 ? <>Loading…</> : null
}
interface SurfaceDataProps {
  readonly id: number
  readonly content: string
  readonly storage: string
  readonly library: Library
}
export function SurfaceData({ id, content, storage, library }: SurfaceDataProps) {
  const runtime = useAtomSuspense(AppRuntime)
  const [error, setError] = useState<OpenUIError>()
  const sources = useMemo(
    () => Option.getOrUndefined(Option.liftThrowable(bindings)(content, library)),
    [content, library],
  )
  const invoke = (method: Method) => (input: Parameters<typeof decodeArgs>[0]) =>
    Effect.runPromiseWith(runtime.value)(
      decodeArgs(input).pipe(Effect.flatMap(args => request('chat.invoke', { id, method, args }))),
    )
  if (!sources || error?.source === 'parser' || error?.source === 'runtime')
    return <p role="alert">Unable to render this response.</p>
  return (
    <Renderer.Root
      library={library}
      response={content}
      publishObservability={false}
      toolProvider={{
        query: invoke('query'),
        mutation: invoke('mutation'),
        'kv.get': invoke('kv.get'),
        'kv.list': invoke('kv.list'),
        'kv.set': invoke('kv.set'),
        'kv.delete': invoke('kv.delete'),
      }}
      onError={errors => setError(errors.find(e => e.severity !== 'warning'))}
    >
      {sources.kv.length > 0 && <Refresh topic={'app-kv:' + storage} queries={sources.kv} />}
      {sources.functions.length > 0 && <Refresh topic="functions" queries={sources.functions} />}
      <Renderer.Content />
      <InitialQueryLoading />
      {error && (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {error.message}
        </p>
      )}
      <Renderer.QueryError>
        <Renderer.Retry className="mt-2 text-sm font-medium underline">Retry</Renderer.Retry>
      </Renderer.QueryError>
    </Renderer.Root>
  )
}
