import {
  WebApiRpc,
  type RequestPayload,
  type RequestType,
  type ServerPushFrame,
} from '@blob-1/contracts'
import { Clock, Effect, Layer, Predicate, PubSub, Queue, Result, Schema, Stream } from 'effect'
import { Digest } from 'effect/crypto'
import { Hex } from 'effect/encoding'
import { RpcServer, RpcSerialization } from 'effect/rpc'
import { SqlClient, SqlError } from 'effect/sql'
import type { FromClientEncoded, FromServerEncoded } from 'effect/rpc/RpcMessage'
import { ResponseDefectEncoded } from 'effect/rpc/RpcMessage'

import { Access, type AccessError } from '../../access/Access.ts'
import { WebChat } from '../../messengers/index.ts'
import { PluginChangeEvents, Plugins } from '../../plugins/index.ts'
import { AgentRegistryStore } from '../../serve/agents.ts'
import { Sealer } from '../../store/Sealer.ts'
import { closeWebSocket, sendWebSocket, type UpgradedWebSocket } from '../upgrade.ts'
import { webApiHandlers } from './handlers.ts'
import { pushMonitor } from './monitor.ts'
import { WebApi, type WebApiAccept } from './types.ts'

export { WebApi } from './types.ts'

const writeTopics = {
  'agents.list': null,
  'agents.create': 'agents',
  'agents.rename': 'agents',
  'providers.list': null,
  'providers.add': 'providers',
  'providers.setKey': 'providers',
  'providers.remove': 'providers',
  'models.catalog': null,
  'models.setEnabled': 'models',
  'agents.models.get': null,
  'agents.models.setMain': 'models',
  'agents.models.setCompaction': 'models',
  'agents.models.setUtility': 'models',
  'agents.models.setDecision': 'models',
  'plugins.list': null,
  'plugins.setEnabled': 'plugins',
  'plugins.rollback': 'plugins',
  'plugins.reload': 'plugins',
  'chat.history': null,
  'chat.send': null,
} satisfies Record<RequestType, 'agents' | 'providers' | 'models' | 'plugins' | null>

const payloadAgentId = (payload: RequestPayload<RequestType>) => {
  if ('agentId' in payload && Predicate.isString(payload.agentId)) return payload.agentId
  if ('id' in payload && Predicate.isString(payload.id)) return payload.id
  return undefined
}

const changeFor = <K extends RequestType>(type: K, payload: RequestPayload<K>) => {
  const topic = writeTopics[type]
  if (topic === null) return null
  const agentScoped =
    type.startsWith('agents.models.') ||
    type.startsWith('plugins.') ||
    type === 'agents.create' ||
    type === 'agents.rename'
  const agentId = agentScoped ? payloadAgentId(payload) : undefined
  return agentId === undefined
    ? { type: 'changed' as const, topic }
    : { type: 'changed' as const, topic, agentId }
}

const encodeDefectUnsafe = Schema.encodeSync(Schema.toCodecJson(Schema.Defect()))

const ignoreClientMessage = () => Effect.void

const sessionTokenFromCookie = (cookieHeader: string | undefined) => {
  if (cookieHeader === undefined) return undefined
  for (const part of cookieHeader.split(';')) {
    const separator = part.indexOf('=')
    if (separator < 0) continue
    if (part.slice(0, separator).trim() === 'blob_session') return part.slice(separator + 1)
  }
  return undefined
}

const RequestIdSchema = Schema.Union([Schema.String, Schema.Number])

const ClientFrameSchema = Schema.Union([
  Schema.TaggedStruct('Request', {
    id: RequestIdSchema,
    tag: Schema.String,
    payload: Schema.Unknown,
    headers: Schema.Array(Schema.mutable(Schema.Tuple([Schema.String, Schema.String]))),
    isNotification: Schema.optionalKey(Schema.Literal(true)),
    discard: Schema.optionalKey(Schema.Literal(true)),
    traceId: Schema.optionalKey(Schema.String),
    spanId: Schema.optionalKey(Schema.String),
    sampled: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.TaggedStruct('Ack', { requestId: RequestIdSchema }),
  Schema.TaggedStruct('Interrupt', { requestId: RequestIdSchema }),
  Schema.TaggedStruct('Ping', {}),
  Schema.TaggedStruct('Eof', {}),
])

const decodeClientFrame = Schema.decodeUnknownSync(ClientFrameSchema)

interface Client {
  readonly id: number
  readonly parser: ReturnType<RpcSerialization.RpcSerialization['Service']['makeUnsafe']>
  readonly upgraded: UpgradedWebSocket
  readonly cookieHeader: string | undefined
}

const webApi = Effect.fn('WebApi.build')(function* () {
  const registry = yield* AgentRegistryStore
  const sql = yield* SqlClient.SqlClient
  const sealer = yield* Sealer
  const webChat = yield* WebChat
  const plugins = yield* Plugins
  const pluginChanges = yield* PluginChangeEvents
  const access = yield* Access
  const apiScope = yield* Effect.scope
  const deps = { sql, sealer, webChat, plugins, registry }

  const authenticatePassive = Effect.fn('WebApi.authenticatePassive')(
    function* (cookieHeader: string | undefined) {
      const token = sessionTokenFromCookie(cookieHeader)
      if (token === undefined || !/^[0-9a-fA-F]{64}$/.test(token)) return false
      const raw = Hex.decode(token)
      if (Result.isFailure(raw)) return false
      const digest = yield* Digest.Digest
      const hash = yield* digest.digest(Digest.sha256, raw.success)
      const now = Math.floor((yield* Clock.currentTimeMillis) / 1000)
      return yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* sql`
            DELETE FROM web_sessions
            WHERE hash = ${hash} AND expires <= ${now}
          `
          const rows = yield* sql<{ readonly valid: number }>`
            SELECT EXISTS(SELECT 1 FROM web_sessions WHERE hash = ${hash} AND expires > ${now}) AS valid
          `
          return rows[0]?.valid === 1
        }),
      )
    },
    effect => effect.pipe(Effect.provide(Digest.layerWebCrypto)),
  )

  const events = yield* PubSub.unbounded<ServerPushFrame>()
  const publish = (frame: ServerPushFrame) => PubSub.publish(events, frame).pipe(Effect.asVoid)
  const monitor = pushMonitor(deps, publish)
  yield* monitor.scan
  yield* monitor.run.pipe(Effect.forkScoped)

  const base = webApiHandlers(deps)
  const withChange = <K extends RequestType, A, E, R>(
    type: K,
    payload: RequestPayload<K>,
    effect: Effect.Effect<A, E, R>,
  ) =>
    Effect.tap(effect, () => {
      const change = changeFor(type, payload)
      return change === null ? Effect.void : publish(change)
    })

  const handlers = WebApiRpc.of({
    'agents.list': payload => withChange('agents.list', payload, base['agents.list'](payload)),
    'agents.create': payload =>
      withChange('agents.create', payload, base['agents.create'](payload)),
    'agents.rename': payload =>
      withChange('agents.rename', payload, base['agents.rename'](payload)),
    'providers.list': payload =>
      withChange('providers.list', payload, base['providers.list'](payload)),
    'providers.add': payload =>
      withChange('providers.add', payload, base['providers.add'](payload)),
    'providers.setKey': payload =>
      withChange('providers.setKey', payload, base['providers.setKey'](payload)),
    'providers.remove': payload =>
      withChange('providers.remove', payload, base['providers.remove'](payload)),
    'models.catalog': payload =>
      withChange('models.catalog', payload, base['models.catalog'](payload)),
    'models.setEnabled': payload =>
      withChange('models.setEnabled', payload, base['models.setEnabled'](payload)),
    'agents.models.get': payload =>
      withChange('agents.models.get', payload, base['agents.models.get'](payload)),
    'agents.models.setMain': payload =>
      withChange('agents.models.setMain', payload, base['agents.models.setMain'](payload)),
    'agents.models.setCompaction': payload =>
      withChange(
        'agents.models.setCompaction',
        payload,
        base['agents.models.setCompaction'](payload),
      ),
    'agents.models.setUtility': payload =>
      withChange('agents.models.setUtility', payload, base['agents.models.setUtility'](payload)),
    'agents.models.setDecision': payload =>
      withChange('agents.models.setDecision', payload, base['agents.models.setDecision'](payload)),
    'plugins.list': payload => withChange('plugins.list', payload, base['plugins.list'](payload)),
    'plugins.setEnabled': payload =>
      withChange('plugins.setEnabled', payload, base['plugins.setEnabled'](payload)),
    'plugins.rollback': payload =>
      withChange('plugins.rollback', payload, base['plugins.rollback'](payload)),
    'plugins.reload': payload =>
      withChange('plugins.reload', payload, base['plugins.reload'](payload)),
    'chat.history': payload => withChange('chat.history', payload, base['chat.history'](payload)),
    'chat.send': payload => withChange('chat.send', payload, base['chat.send'](payload)),
    'events.subscribe': () =>
      Stream.merge(
        Stream.fromPubSub(events),
        pluginChanges.stream.pipe(
          Stream.map(change => ({
            type: 'changed' as const,
            topic: 'plugins' as const,
            agentId: change.agentId,
          })),
        ),
      ),
  })

  const serialization = RpcSerialization.json
  const disconnects = yield* Queue.unbounded<number>()
  const clients = new Map<number, Client>()
  const clientIds = new Set<number>()
  let nextClientId = 0
  let writeRequest: (clientId: number, message: FromClientEncoded) => Effect.Effect<void> =
    ignoreClientMessage

  const encodedResponse = (client: Client, response: FromServerEncoded) => {
    try {
      return client.parser.encode(response)
    } catch (cause) {
      return client.parser.encode(ResponseDefectEncoded(encodeDefectUnsafe(cause)))
    }
  }

  const send = (client: Client, response: FromServerEncoded) => {
    const encoded = encodedResponse(client, response)
    if (encoded === undefined) return Effect.void
    const payload = Predicate.isString(encoded) ? encoded : new Uint8Array(encoded)
    return sendWebSocket(client.upgraded, payload)
  }

  const sendParseDefect = (client: Client, cause: unknown) =>
    send(client, ResponseDefectEncoded(encodeDefectUnsafe(cause)))

  const processData = (client: Client, data: string | Uint8Array<ArrayBuffer>) => {
    let decoded: ReadonlyArray<FromClientEncoded>
    try {
      decoded = client.parser.decode(data).map(frame => decodeClientFrame(frame))
    } catch (cause) {
      return sendParseDefect(client, cause)
    }
    return Effect.forEach(decoded, message => writeRequest(client.id, message), { discard: true })
  }

  const cleanup = (client: Client) =>
    Effect.uninterruptible(
      Effect.gen(function* () {
        if (clients.delete(client.id)) {
          clientIds.delete(client.id)
          yield* Queue.offer(disconnects, client.id)
        }
        yield* closeWebSocket(client.upgraded)
      }),
    )

  const checkSocketSession = Effect.fnUntraced(
    function* (
      client: Client,
      authenticate: (
        cookieHeader: string | undefined,
      ) => Effect.Effect<boolean, AccessError | SqlError.SqlError>,
    ) {
      const valid = yield* authenticate(client.cookieHeader)
      if (valid) return true
      yield* closeWebSocket(client.upgraded, 4401, 'unauthorized')
      return false
    },
    (effect, client) => {
      const closeAsFailure = closeWebSocket(client.upgraded, 1011).pipe(Effect.as(false))
      return effect.pipe(
        Effect.catchTags({
          AccessError: () => closeAsFailure,
          SqlError: () => closeAsFailure,
        }),
      )
    },
  )

  const receive = Effect.fn('WebApi.receive')(
    function* (client: Client) {
      const receiveMessages = Effect.gen(function* () {
        while (true) {
          const event = yield* Queue.take(client.upgraded.events)
          if (event.type === 'close') return
          const valid = yield* checkSocketSession(client, cookieHeader =>
            access.authenticate(cookieHeader).pipe(Effect.map(session => session !== undefined)),
          )
          if (!valid) return
          yield* processData(client, event.payload)
        }
      })

      const revalidateSession = Effect.gen(function* () {
        while (true) {
          yield* Effect.sleep(30_000)
          if (!(yield* checkSocketSession(client, authenticatePassive))) return
        }
      })

      yield* Effect.raceFirst(receiveMessages, revalidateSession)
    },
    (effect, client) => Effect.ensuring(effect, cleanup(client)),
  )

  const protocol = yield* RpcServer.Protocol.make(write => {
    writeRequest = write
    return Effect.succeed({
      disconnects,
      send: (clientId: number, response: FromServerEncoded) => {
        const client = clients.get(clientId)
        return client === undefined ? Effect.void : send(client, response)
      },
      end: (clientId: number) => {
        const client = clients.get(clientId)
        return client === undefined ? Effect.void : closeWebSocket(client.upgraded)
      },
      clientIds: Effect.succeed(clientIds),
      initialMessage: Effect.succeedNone,
      supportsAck: true,
      supportsTransferables: false,
      supportsSpanPropagation: false,
      supportsNotifications: true,
      codecFor: serialization.codecFor,
    })
  })

  yield* RpcServer.make(WebApiRpc).pipe(
    Effect.provide(WebApiRpc.toLayer(handlers)),
    Effect.provideService(RpcServer.Protocol, protocol),
    Effect.forkScoped,
  )

  const accept = Effect.fn('WebApi.accept')(function* ({ upgraded, cookieHeader }: WebApiAccept) {
    const client: Client = {
      id: nextClientId++,
      parser: serialization.makeUnsafe(),
      upgraded,
      cookieHeader,
    }
    clients.set(client.id, client)
    clientIds.add(client.id)
    yield* receive(client).pipe(Effect.forkIn(apiScope))
  })

  return { accept }
})

export const webApiLayer = Layer.effect(WebApi, webApi())
