import { Clock, Effect, Schema } from 'effect'
import { Digest, SecureRandom } from 'effect/crypto'
import { HttpServerRequest, HttpServerResponse } from 'effect/http'

import { IpcError } from '../agent/ipc.ts'
import { ToolContext } from '../agent/services/tools.ts'
import { KV_CONFLICT_ERROR_TAG, type EventInput } from '../agent/protocol/index.ts'
import { redactJsonStr } from './redact.ts'

const MAX_NAME_LENGTH = 100
const DEFAULT_TTL_MINUTES = 1440
const MAX_TTL_MINUTES = 10_080
const DEFAULT_MAX_USES = 1
const MAX_ACTIVE_CALLBACKS = 200
const MAX_BODY_BYTES = 64 * 1024
const CALLBACK_PREFIX = 'callback/'
const CALLBACK_ID_LENGTH = 16
const TOKEN_LENGTH = 43
const UINT32_MAX = 4_294_967_295
const TOKEN_ALPHABET = '_-0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'

const integer = Schema.Number.check(Schema.isInt({ toJsonSchema: () => ({ type: 'integer' }) }))
const hiddenUint32Maximum = Schema.isLessThanOrEqualTo(UINT32_MAX, {
  toJsonSchema: () => ({}),
})

export const CallbackToolInput = Schema.Struct({
  name: Schema.String.annotate({
    description: "Short label for the callback (e.g. 'pr-build' or 'research-thread')",
  }),
  for: Schema.optionalKey(
    Schema.String.annotate({
      description: 'Optional originating reply or destination token (m… or d…)',
    }),
  ),
  ttl_minutes: Schema.optionalKey(
    integer
      .check(Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(MAX_TTL_MINUTES))
      .annotate({
        description: 'Expiry in minutes (default 1440 = 24h, max 10080 = 7d)',
      }),
  ),
  max_uses: Schema.optionalKey(
    integer.check(Schema.isGreaterThanOrEqualTo(0), hiddenUint32Maximum).annotate({
      description:
        'Maximum POST hits before expiry (default 1 = one-shot; 0 = unlimited until expiry)',
    }),
  ),
})
export type CallbackToolInput = typeof CallbackToolInput.Type

export const CALLBACK_TOOL_DESCRIPTION =
  'Create a temporary webhook URL that wakes the main agent when an outside job or agent POSTs a result to it. It is one-shot and lasts 24 hours by default (max_uses 1, ttl_minutes 1440, up to 10080 for 7 days). Pass max_uses: 0 for unlimited uses until expiry, or any positive integer for a fixed hit limit. Pass the originating reply or destination token, such as m12 or d5, as for when known, so the main agent knows where to report. Returns the URL.'

class CallbackToolError extends Schema.TaggedError<
  CallbackToolError,
  { readonly brand: unique symbol }
>()('CallbackToolError', { message: Schema.String }) {}

const StoredCallback = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  tokenHash: Schema.String,
  forToken: Schema.NullOr(Schema.String),
  remainingUses: Schema.NullOr(Schema.Natural),
  expiresAt: Schema.Int,
  createdAt: Schema.Int,
})
type StoredCallback = typeof StoredCallback.Type

interface ConsumedCallback {
  readonly callback: StoredCallback
  readonly remainingUses: number | null
}

const decodeStoredCallback = Schema.decodeUnknownEffect(StoredCallback)
const callbackKey = (tokenHash: string) => `${CALLBACK_PREFIX}${tokenHash}`
const toolError = (message: string) => new CallbackToolError({ message })
const trimTrailingSlashes = (url: string) => url.replace(/\/+$/u, '')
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

const validForToken = (token: string) => {
  if (token.length < 2 || token.length > 32) return false
  const first = token.charCodeAt(0)
  if (first !== 109 && first !== 100) return false
  for (let index = 1; index < token.length; index += 1) {
    const digit = token.charCodeAt(index)
    if (digit < 48 || digit > 57) return false
  }
  return true
}

const inactive = (callback: StoredCallback, now: number) =>
  callback.expiresAt <= now || (callback.remainingUses !== null && callback.remainingUses <= 0)

const cleanupAt = Effect.fn('Callbacks.cleanupAt')(function* (now: number) {
  const entries = yield* Agent.Kv.list(CALLBACK_PREFIX)
  for (const entry of entries) {
    const callback = yield* decodeStoredCallback(entry.value)
    if (inactive(callback, now)) yield* Agent.Kv.delete(entry.key)
  }
})

export const cleanupCallbackStore = Effect.gen(function* () {
  yield* cleanupAt(yield* nowSeconds)
})

const validateName = (raw: string) => {
  const name = raw.trim()
  if (name === '') return Effect.fail(toolError('name is required'))
  if ([...name].length > MAX_NAME_LENGTH) {
    return Effect.fail(toolError(`name must be at most ${MAX_NAME_LENGTH} characters`))
  }
  return Effect.succeed(name)
}

const validateForToken = (raw: string | undefined) => {
  const trimmed = raw?.trim()
  if (trimmed === undefined || trimmed === '') return Effect.succeed(null)
  if (!validForToken(trimmed)) {
    return Effect.fail(toolError('for token must look like m<digits> or d<digits>'))
  }
  return Effect.succeed(trimmed)
}

export const runCallbackTool = Effect.fn('Callbacks.runCallbackTool')(function* (
  input: CallbackToolInput,
) {
  const context = yield* ToolContext
  if (context.origin !== 'web') {
    return yield* toolError('callback creation can only be invoked from web chat')
  }
  const publicUrl = yield* Agent.Start.publicUrl
  if (publicUrl === null) {
    return yield* toolError(
      'public URL is not configured; start agent serve with --public-url to create callback URLs',
    )
  }

  const name = yield* validateName(input.name)
  const forToken = yield* validateForToken(input.for)
  const ttlMinutes = input.ttl_minutes ?? DEFAULT_TTL_MINUTES
  const maxUsesInput = input.max_uses ?? DEFAULT_MAX_USES
  const maxUses = maxUsesInput === 0 ? null : maxUsesInput

  const now = yield* nowSeconds
  yield* cleanupAt(now)
  const active = yield* Agent.Kv.list(CALLBACK_PREFIX)
  if (active.length >= MAX_ACTIVE_CALLBACKS) {
    return yield* toolError(`too many active temporary callbacks (limit ${MAX_ACTIVE_CALLBACKS})`)
  }

  const token = `cbk_${yield* randomId(TOKEN_LENGTH)}`
  const tokenHash = yield* sha256Hex(token)
  const callback: StoredCallback = {
    id: yield* randomId(CALLBACK_ID_LENGTH),
    name,
    tokenHash,
    forToken,
    remainingUses: maxUses,
    expiresAt: now + ttlMinutes * 60,
    createdAt: now,
  }
  yield* Agent.Kv.set(callbackKey(tokenHash), callback, 0)

  const routeBase = yield* Agent.Start.routeBase
  const url = `${trimTrailingSlashes(publicUrl)}${trimTrailingSlashes(routeBase)}/cb/${token}`
  const usesDisplay = maxUses === null ? 'unlimited' : maxUses.toString()
  return `url: ${url}\nmax_uses: ${usesDisplay}\nexpires_in_minutes: ${ttlMinutes}`
})

const isIpcError = Schema.is(IpcError)
const isKvConflict = <E>(error: E) => isIpcError(error) && error.tag === KV_CONFLICT_ERROR_TAG

const retryConflicts = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.retry(effect, {
    times: 10,
    while: error => isKvConflict(error),
  })

const consumeCallback = Effect.fn('Callbacks.consumeCallback')(function* (tokenHash: string) {
  const now = yield* nowSeconds
  yield* cleanupAt(now)

  const key = callbackKey(tokenHash)
  const entry = yield* Agent.Kv.get(key)
  if (entry === null) return undefined
  const callback = yield* decodeStoredCallback(entry.value)
  if (inactive(callback, now)) return undefined

  if (callback.remainingUses === null) {
    return { callback, remainingUses: null } satisfies ConsumedCallback
  }

  const remainingUses = callback.remainingUses - 1
  const updated: StoredCallback = { ...callback, remainingUses }
  yield* Agent.Kv.set(key, updated, entry.version)
  if (remainingUses === 0) yield* Agent.Kv.delete(key)
  return { callback, remainingUses } satisfies ConsumedCallback
})

const consumeWithRetries = (tokenHash: string) => retryConflicts(consumeCallback(tokenHash))

const restoreCallbackUse = Effect.fn('Callbacks.restoreCallbackUse')(function* (
  consumed: ConsumedCallback,
) {
  if (consumed.remainingUses === null) return
  const now = yield* nowSeconds
  if (consumed.callback.expiresAt <= now) return
  const key = callbackKey(consumed.callback.tokenHash)
  const entry = yield* Agent.Kv.get(key)
  if (entry === null) {
    yield* Agent.Kv.set(key, { ...consumed.callback, remainingUses: 1 }, 0)
    return
  }
  const stored = yield* decodeStoredCallback(entry.value)
  if (stored.remainingUses === null) return
  yield* Agent.Kv.set(key, { ...stored, remainingUses: stored.remainingUses + 1 }, entry.version)
})

const restoreWithRetries = (consumed: ConsumedCallback) =>
  retryConflicts(restoreCallbackUse(consumed))

const emptyPayload = '(empty payload)'

const inboundCallback = Effect.gen(function* () {
  const params = yield* Agent.Http.params
  const token = params['token']
  if (token === undefined) return HttpServerResponse.empty({ status: 404 })

  const request = yield* HttpServerRequest.HttpServerRequest
  const text = (yield* request.text).trim()
  const payload = redactJsonStr(text === '' ? emptyPayload : text)

  const consumed = yield* consumeWithRetries(yield* sha256Hex(token))
  if (consumed === undefined) return HttpServerResponse.empty({ status: 404 })
  const baseWakeInput = {
    kind: 'event' as const,
    source: 'callback',
    name: consumed.callback.name,
    text: payload,
  }
  const wakeInput: EventInput =
    consumed.callback.forToken === null
      ? baseWakeInput
      : { ...baseWakeInput, for: consumed.callback.forToken }
  return yield* Agent.Chat.wake(wakeInput).pipe(
    Effect.tapError(() => restoreWithRetries(consumed)),
    Effect.andThen(
      HttpServerResponse.json({ ok: true, remainingUses: consumed.remainingUses }, { status: 202 }),
    ),
    Effect.catchTags({
      IpcError: error =>
        HttpServerResponse.json({ ok: false, error: error.message }, { status: 503 }),
    }),
  )
})

export const registerCallbackRoute = Agent.Http.route('POST', '/cb/:token', inboundCallback, {
  auth: 'public',
  maxBody: MAX_BODY_BYTES,
})
