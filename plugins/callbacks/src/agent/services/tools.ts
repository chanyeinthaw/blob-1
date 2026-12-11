import { Array as Arr, Context, Effect, Layer, Schema } from 'effect'

import type { AgentEnv } from '../api.ts'
import { PluginClient } from '../internal.ts'
import { IpcError, toIpcError } from '../ipc.ts'
import type { ToolCallContext, ToolRegistration, ToolScope } from '../protocol/index.ts'

export class ToolContext extends Context.Service<ToolContext, ToolCallContext>()(
  '@blob-1/plugin-callbacks/agent/services/tools/ToolContext',
) {}

export interface ToolDefinition<A, E extends Error> {
  readonly name: string
  readonly description: string
  readonly scope: Arr.NonEmptyArray<ToolScope>
  readonly input: Schema.Decoder<A>
  readonly run: (input: A) => Effect.Effect<Schema.Json, E, AgentEnv | ToolContext>
}

export interface ToolsService {
  readonly register: <A, E extends Error>(
    definition: ToolDefinition<A, E>,
  ) => Effect.Effect<void, IpcError>
}

export class Tools extends Context.Service<Tools, ToolsService>()(
  '@blob-1/plugin-callbacks/agent/services/tools',
) {
  static readonly register = <A, E extends Error>(definition: ToolDefinition<A, E>) =>
    Effect.flatMap(Tools, service => service.register(definition))
}

export type InvokeTool = (
  name: string,
  args: Schema.Json,
  context: ToolCallContext,
) => Effect.Effect<Schema.Json, Error, AgentEnv>

export interface ToolRecord {
  readonly registration: ToolRegistration
  readonly invoke: InvokeTool
}

export interface ToolRegistryService {
  readonly set: (name: string, record: ToolRecord) => void
  readonly registrations: () => ReadonlyArray<ToolRegistration>
  readonly invoke: InvokeTool
}

export class ToolRegistry extends Context.Service<ToolRegistry, ToolRegistryService>()(
  '@blob-1/plugin-callbacks/agent/services/tools/ToolRegistry',
) {
  static readonly layer = Layer.sync(ToolRegistry, () => {
    const tools = new Map<string, ToolRecord>()
    return ToolRegistry.of({
      set: (name, record) => {
        tools.set(name, record)
      },
      registrations: () => [...tools.values()].map(tool => tool.registration),
      invoke: Effect.fn('ToolRegistry.invoke')(function* (name, args, context) {
        const tool = tools.get(name)
        if (tool === undefined) {
          return yield* new IpcError({ tag: 'error', message: `No tool registered as ${name}` })
        }
        return yield* tool.invoke(name, args, context)
      }),
    })
  })

  static readonly layerWithTools = Layer.effect(
    Tools,
    Effect.gen(function* () {
      const { client } = yield* PluginClient
      const registry = yield* ToolRegistry

      const register = Effect.fn('Tools.register')(function* <A, E extends Error>(
        definition: ToolDefinition<A, E>,
      ) {
        const inputCodec = Schema.toCodecJson(definition.input)
        const decodeInput = Schema.decodeUnknownEffect(inputCodec)
        const invoke: InvokeTool = Effect.fn('Tools.invoke')(
          function* (_name, args, _context) {
            const input = yield* decodeInput(args)
            return yield* definition.run(input)
          },
          (effect, _name, _args, context) =>
            effect.pipe(Effect.provideService(ToolContext, context)),
        )
        const registration: ToolRegistration = {
          name: definition.name,
          description: definition.description,
          scope: definition.scope,
          inputSchema: inputJsonSchema(definition.input),
        }
        const record: ToolRecord = { registration, invoke }
        registry.set(definition.name, record)
        yield* client['tools.register']({ tools: [...registry.registrations()] }).pipe(
          Effect.mapError(toIpcError),
        )
      })

      return Tools.of({ register })
    }),
  )
}

const decodeJsonObject = Schema.decodeUnknownSync(Schema.JsonObject)

const inputJsonSchema = (input: Schema.Constraint) => {
  const document = Schema.toJsonSchemaDocument(input)
  return decodeJsonObject(
    Object.keys(document.definitions).length === 0
      ? document.schema
      : { ...document.schema, $defs: document.definitions },
  )
}
