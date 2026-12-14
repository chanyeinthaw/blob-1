import { Effect, JsonSchema, Schema, SchemaRepresentation } from 'effect'
import { changed, problem } from '../shared/services.ts'
import { call } from './calls.ts'
import type { Peer } from './protocol.ts'

const descriptor = Schema.Struct({
  name: Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9_-]+$/)),
  description: Schema.String,
  kind: Schema.Literals(['query', 'mutation']),
  input_schema: Schema.JsonObject,
  output_schema: Schema.JsonObject,
})
const descriptors = Schema.decodeUnknownEffect(Schema.Array(descriptor))
const invocation = Schema.decodeUnknownEffect(
  Schema.Struct({
    extension: Schema.NonEmptyString,
    name: Schema.NonEmptyString,
    arguments: Schema.optional(Schema.JsonObject),
    timeout: Schema.optional(
      Schema.Finite.check(Schema.isBetween({ minimum: 0, exclusiveMinimum: true, maximum: 86400 })),
    ),
  }),
)
const validate = (document: Schema.JsonObject) => {
  const schema = SchemaRepresentation.fromJsonSchemaDocument(
    JsonSchema.fromSchemaDraft2020_12(document),
  )
  return Schema.decodeUnknownEffect(Schema.toType(schema), { onExcessProperty: 'error' })
}
const compile = (spec: typeof descriptor.Type) => ({
  spec,
  input: validate(spec.input_schema),
  output: validate(spec.output_schema),
})
export type RegisteredFunction = ReturnType<typeof compile>
type Caller =
  | { type: 'extension'; id: string }
  | { type: 'ui'; id: number }
  | { type: 'app'; id: string }
  | { type: 'core' | 'agent' }

export const registerFunctions = Effect.fn('Functions.register')(function* (
  peer: Peer,
  p: Schema.JsonObject,
) {
  const specs = yield* descriptors(p.functions)
  if (new Set(specs.map(s => s.name)).size !== specs.length)
    return yield* problem('Duplicate function name')
  peer.functions = yield* Effect.try({
    try: () => specs.map(compile),
    catch: e => problem('Invalid function schema: ' + String(e)),
  })
  yield* changed('functions')
  return { registered: specs.length }
})
export function functionRouter(peers: Map<string, Peer>) {
  const list = (extension?: string) => ({
    functions: Array.from(peers.values())
      .filter(peer => !extension || peer.id === extension)
      .flatMap(peer => peer.functions.map(({ spec }) => ({ extension: peer.id, ...spec }))),
  })
  const invoke = Effect.fn('Functions.invoke')(function* (
    params: Schema.JsonObject,
    caller: Caller = { type: 'core' },
    kind?: 'query' | 'mutation',
  ) {
    const p = yield* invocation(params)
    const peer = peers.get(p.extension)
    if (!peer) return yield* problem('Extension offline: ' + p.extension)
    const fn = peer.functions.find(f => f.spec.name === p.name)
    if (!fn) return yield* problem('Unknown function: ' + p.extension + '.' + p.name)
    if (kind && fn.spec.kind !== kind) return yield* problem('Expected a ' + kind + ' function')
    const args = p.arguments ?? {}
    yield* fn
      .input(args)
      .pipe(Effect.mapError(e => problem('Invalid arguments for ' + p.name + ': ' + e.message)))
    const result = yield* call(
      peer,
      { type: 'function.call', name: p.name, arguments: args, caller },
      p.timeout ?? 300,
    )
    yield* fn
      .output(result)
      .pipe(Effect.mapError(e => problem('Invalid result from ' + p.name + ': ' + e.message)))
    if (fn.spec.kind === 'mutation') yield* changed('functions')
    return result
  })
  return { list, invoke }
}
export type FunctionRouter = ReturnType<typeof functionRouter>
