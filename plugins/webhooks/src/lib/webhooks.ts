import { Clock, DateTime, Effect, Schema } from 'effect'
import { Digest, SecureRandom } from 'effect/crypto'
import { HttpServerRequest, HttpServerResponse } from 'effect/http'

import { IpcError } from '../agent/ipc.ts'
import { ToolContext } from '../agent/services/tools.ts'
import { KV_CONFLICT_ERROR_TAG } from '../agent/protocol/index.ts'
import { redactJsonStr } from './redact.ts'

const MAX_NAME_LENGTH = 80
const MAX_BODY_BYTES = 64 * 1024
const HOOK_PREFIX = 'hook/'
const HOOK_ID_LENGTH = 16
const TOKEN_LENGTH = 43
const TOKEN_ALPHABET = '_-0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'

export const WebhookToolInput = Schema.Struct({
  action: Schema.Literals(['list', 'create', 'enable', 'disable', 'remove']).annotate({
    description: 'What to do',
  }),
  name: Schema.optionalKey(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(MAX_NAME_LENGTH)).annotate({
      description: 'Webhook name (required for create)',
    }),
  ),
  id: Schema.optionalKey(
    Schema.String.annotate({
      description: 'Webhook id (required for enable, disable and remove)',
    }),
  ),
})
export type WebhookToolInput = typeof WebhookToolInput.Type

export const WEBHOOK_TOOL_DESCRIPTION =
  'Manage persistent inbound webhooks for this bot. Incoming POSTs wake chat as <event source="webhook">. Webhooks are capability URLs owned by this bot: listing and creating returns their URLs, like callback. Only run create, enable, disable, or remove when asked from a DM, web chat, or the bot\'s home channel.'

class WebhookToolError extends Schema.TaggedError<
  WebhookToolError,
  { readonly brand: unique symbol }
>()('WebhookToolError', { message: Schema.String }) {}

const StoredWebhook = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  tokenHash: Schema.String,
  enabled: Schema.Boolean,
  createdAt: Schema.Int,
  lastTriggeredAt: Schema.NullOr(Schema.Int),
})
type StoredWebhook = typeof StoredWebhook.Type

interface StoredEntry {
  readonly hook: StoredWebhook
  readonly version: number
}

const decodeStoredWebhook = Schema.decodeUnknownEffect(StoredWebhook)

const hookKey = (id: string) => `${HOOK_PREFIX}${id}`
const hookPath = (token: string) => `/hooks/${token}`

const nowSeconds = Clock.currentTimeMillis.pipe(Effect.map(ms => Math.floor(ms / 1000)))

const randomId = Effect.fnUntraced(
  function* (length: number) {
    const random = yield* SecureRandom.SecureRandom
    const bytes = yield* random.randomBytes(length)
    let id = ''
    for (const byte of bytes) id += TOKEN_ALPHABET.charAt(byte & 63)
    return id
  },
  effect => effect.pipe(Effect.provide(SecureRandom.layerWebCrypto)),
)

const sha256Hex = Effect.fnUntraced(
  function* (text: string) {
    const digest = yield* Digest.Digest
    return yield* digest.digestHex(Digest.sha256, new TextEncoder().encode(text))
  },
  effect => effect.pipe(Effect.provide(Digest.layerWebCrypto)),
)

const sortedEntries = (entries: ReadonlyArray<StoredEntry>) =>
  entries.toSorted((left, right) => {
    if (left.hook.createdAt !== right.hook.createdAt) {
      return right.hook.createdAt - left.hook.createdAt
    }
    if (left.hook.id === right.hook.id) return 0
    return left.hook.id < right.hook.id ? -1 : 1
  })

const decodeEntry = (entry: { readonly value: Schema.Json; readonly version: number }) =>
  decodeStoredWebhook(entry.value).pipe(Effect.map(hook => ({ hook, version: entry.version })))

const listEntries = Effect.fn('Webhooks.listEntries')(function* () {
  const entries = yield* Agent.Kv.list(HOOK_PREFIX)
  const decoded: Array<StoredEntry> = []
  for (const entry of entries) decoded.push(yield* decodeEntry(entry))
  return sortedEntries(decoded)
})

const getEntry = Effect.fn('Webhooks.getEntry')(function* (id: string) {
  const entry = yield* Agent.Kv.get(hookKey(id))
  if (entry === null) return undefined
  return yield* decodeEntry(entry)
})

const findByTokenHash = (tokenHash: string) =>
  listEntries().pipe(
    Effect.map(entries => entries.find(entry => entry.hook.tokenHash === tokenHash)),
  )

const isIpcError = Schema.is(IpcError)

const isKvConflict = <E>(error: E) => isIpcError(error) && error.tag === KV_CONFLICT_ERROR_TAG

const retryConflicts = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.retry(effect, {
    times: 10,
    while: error => isKvConflict(error),
  })

const trimTrailingSlashes = (url: string) => url.replace(/\/+$/u, '')

const webhookUrl = (publicUrl: string | null, routeBase: string, token: string) => {
  const path = `${trimTrailingSlashes(routeBase)}${hookPath(token)}`
  return publicUrl === null ? path : `${trimTrailingSlashes(publicUrl)}${path}`
}

const formatTimestamp = (timestamp: number) =>
  DateTime.formatIso(DateTime.makeUnsafe(timestamp * 1000)).replace('.000Z', '+00:00')

const toolError = (message: string) => new WebhookToolError({ message })

const hookToken = Effect.fn('Webhooks.hookToken')(function* (id: string) {
  const token = yield* Agent.Secrets.get(hookKey(id))
  if (token === null) return yield* toolError('webhook secret not found')
  return token
})

const listHooks = Effect.gen(function* () {
  const entries = yield* listEntries()
  if (entries.length === 0) return 'no webhooks'

  const publicUrl = yield* Agent.Start.publicUrl
  const routeBase = yield* Agent.Start.routeBase
  const lines: Array<string> = []
  for (const { hook } of entries) {
    const state = hook.enabled ? 'enabled' : 'disabled'
    const last = hook.lastTriggeredAt === null ? 'never' : formatTimestamp(hook.lastTriggeredAt)
    const token = yield* hookToken(hook.id)
    lines.push(
      `${hook.id} ${hook.name} ${state} url=${webhookUrl(publicUrl, routeBase, token)} last_triggered_at=${last}`,
    )
  }
  return lines.join('\n')
})

const updateEnabled = Effect.fn('Webhooks.updateEnabled')(
  function* (id: string, enabled: boolean) {
    const entry = yield* getEntry(id)
    if (entry === undefined) return yield* toolError('webhook not found')
    yield* Agent.Kv.set(hookKey(id), { ...entry.hook, enabled }, entry.version)
  },
  effect => retryConflicts(effect),
)

const touchHook = Effect.fn('Webhooks.touchHook')(
  function* (id: string, triggeredAt: number) {
    const entry = yield* getEntry(id)
    if (entry === undefined) return yield* toolError('webhook not found')
    yield* Agent.Kv.set(hookKey(id), { ...entry.hook, lastTriggeredAt: triggeredAt }, entry.version)
  },
  effect => retryConflicts(effect),
)

const removeHook = Effect.fn('Webhooks.removeHook')(function* (id: string) {
  const entry = yield* getEntry(id)
  if (entry === undefined) return yield* toolError('webhook not found')
  yield* Agent.Kv.delete(hookKey(id))
  yield* Agent.Secrets.delete(hookKey(id))
})

const createHook = Effect.fn('Webhooks.createHook')(function* (rawName: string | undefined) {
  const name = rawName?.trim()
  if (name === undefined || name === '') {
    return yield* toolError('name is required for create')
  }
  if ([...name].length > MAX_NAME_LENGTH) {
    return yield* toolError(`name must be at most ${MAX_NAME_LENGTH} characters`)
  }

  const token = yield* randomId(TOKEN_LENGTH)
  const hook: StoredWebhook = {
    id: yield* randomId(HOOK_ID_LENGTH),
    name,
    tokenHash: yield* sha256Hex(token),
    enabled: true,
    createdAt: yield* nowSeconds,
    lastTriggeredAt: null,
  }
  yield* Agent.Secrets.set(hookKey(hook.id), token)
  yield* Agent.Kv.set(hookKey(hook.id), hook)
  const storedToken = yield* hookToken(hook.id)

  const publicUrl = yield* Agent.Start.publicUrl
  const routeBase = yield* Agent.Start.routeBase
  const warning =
    publicUrl === null
      ? "\nwarning: --public-url is not configured; the URL is relative to the agent's public address"
      : ''
  return `id: ${hook.id}\nname: ${hook.name}\nurl: ${webhookUrl(publicUrl, routeBase, storedToken)}${warning}`
})

const requiredId = (id: string | undefined) => id?.trim()

export const runWebhookTool = Effect.fn('Webhooks.runWebhookTool')(function* (
  input: WebhookToolInput,
) {
  if (input.action === 'list') return yield* listHooks
  const context = yield* ToolContext
  if (context.origin !== 'web') {
    return yield* toolError('webhook mutations can only be invoked from web chat')
  }
  if (input.action === 'create') return yield* createHook(input.name)

  const id = requiredId(input.id)
  if (id === undefined || id === '') return yield* toolError('id is required')

  if (input.action === 'remove') {
    yield* removeHook(id)
    return `webhook ${id} removed`
  }

  const enabled = input.action === 'enable'
  yield* updateEnabled(id, enabled)
  return `webhook ${id} ${enabled ? 'enabled' : 'disabled'}`
})

const emptyPayload = '(empty payload)'

const inboundWebhook = Effect.gen(function* () {
  const params = yield* Agent.Http.params
  const token = params['token']
  if (token === undefined) return HttpServerResponse.empty({ status: 404 })

  const found = yield* findByTokenHash(yield* sha256Hex(token))
  if (found === undefined || !found.hook.enabled) {
    return HttpServerResponse.empty({ status: 404 })
  }

  const request = yield* HttpServerRequest.HttpServerRequest
  const text = (yield* request.text).trim()
  const payload = redactJsonStr(text === '' ? emptyPayload : text)
  const wakeFailure = yield* Agent.Chat.wake({
    kind: 'event',
    source: 'webhook',
    name: found.hook.name,
    text: payload,
  }).pipe(
    Effect.catch(error =>
      HttpServerResponse.json({ ok: false, error: error.message }, { status: 503 }),
    ),
  )
  if (wakeFailure !== undefined) return wakeFailure

  yield* touchHook(found.hook.id, yield* nowSeconds)
  return yield* HttpServerResponse.json({ ok: true }, { status: 202 })
})

export const registerWebhookRoute = Agent.Http.route('POST', '/hooks/:token', inboundWebhook, {
  auth: 'public',
  maxBody: MAX_BODY_BYTES,
})

const listWebhookEntries = Effect.gen(function* () {
  const entries = yield* listEntries()
  return yield* HttpServerResponse.json({
    webhooks: entries.map(({ hook }) => ({
      id: hook.id,
      name: hook.name,
      enabled: hook.enabled,
      createdAt: hook.createdAt,
      lastTriggeredAt: hook.lastTriggeredAt,
    })),
  })
})

export const registerWebhookListRoute = Agent.Http.route('GET', '/hooks', listWebhookEntries, {
  auth: 'signed-in',
})
