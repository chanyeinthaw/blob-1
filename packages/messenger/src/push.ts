import { PushInactiveTimeout } from '@blob-1/contracts'
import { MessengerStore, type PushSubscriptionRow } from '@blob-1/storage/messenger'
import { now, ok, Settings } from '@blob-1/shared'
import { Clock, Effect, Schema } from 'effect'
import { HttpBody, HttpClient, HttpClientRequest } from 'effect/http'

const isPushInactiveTimeout = Schema.is(PushInactiveTimeout)
export const defaultPushInactiveTimeout: PushInactiveTimeout = 60

export interface PushPayload {
  readonly title: string
  readonly body: string
  readonly url: string
  readonly tag: string
}

class PushCryptoError extends Schema.TaggedError<
  PushCryptoError,
  { readonly brand: unique symbol }
>()('PushCryptoError', {
  message: Schema.String,
}) {}

const encodeHeader = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Struct({ typ: Schema.String, alg: Schema.String })),
)
const encodeClaims = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Struct({ aud: Schema.String, exp: Schema.Int, sub: Schema.String })),
)
const encodePayload = Schema.encodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      title: Schema.String,
      body: Schema.String,
      url: Schema.String,
      tag: Schema.String,
    }),
  ),
)

const b64url = (data: Uint8Array | ArrayBuffer) =>
  Buffer.from(data instanceof ArrayBuffer ? new Uint8Array(data) : data).toString('base64url')

const b64urlText = (value: string) => Buffer.from(value, 'utf8').toString('base64url')

const fromB64url = (value: string) => {
  const buf = Buffer.from(value, 'base64url')
  const out = new Uint8Array(buf.byteLength)
  out.set(buf)
  return out
}

const textBytes = (value: string) => new TextEncoder().encode(value)

const concatBytes = (...parts: ReadonlyArray<Uint8Array>) => {
  const total = parts.reduce((sum, p) => sum + p.byteLength, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.byteLength
  }
  return out
}

const tryCrypto = <A>(fn: () => Promise<A>) =>
  Effect.tryPromise({
    try: fn,
    catch: cause =>
      new PushCryptoError({
        message: cause instanceof Error ? cause.message : String(cause),
      }),
  })

const generateVapidKeys = tryCrypto(async () => {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])
  const [rawPublic, pkcs8Private] = await Promise.all([
    crypto.subtle.exportKey('raw', pair.publicKey),
    crypto.subtle.exportKey('pkcs8', pair.privateKey),
  ])
  return {
    publicKey: b64url(rawPublic),
    privateKey: b64url(pkcs8Private),
  }
})

export const ensureVapid = Effect.fn('WebPush.ensureVapid')(function* () {
  const db = yield* MessengerStore
  const [existing] = yield* db.getVapid()
  if (existing) return existing
  const generated = yield* generateVapidKeys
  yield* db.saveVapid(generated.publicKey, generated.privateKey)
  const [saved] = yield* db.getVapid()
  return saved ?? generated
})

const signVapidAuth = Effect.fn('WebPush.signVapidAuth')(function* (
  endpoint: string,
  subject: string,
  publicKey: string,
  privateKeyB64: string,
) {
  const aud = new URL(endpoint).origin
  const exp = Math.floor((yield* Clock.currentTimeMillis) / 1000) + 12 * 3600
  const header = b64urlText(yield* encodeHeader({ typ: 'JWT', alg: 'ES256' }))
  const claims = b64urlText(yield* encodeClaims({ aud, exp, sub: subject }))
  const unsigned = `${header}.${claims}`
  const sig = yield* tryCrypto(async () => {
    const key = await crypto.subtle.importKey(
      'pkcs8',
      fromB64url(privateKeyB64),
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['sign'],
    )
    return crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, textBytes(unsigned))
  })
  return `vapid t=${unsigned}.${b64url(sig)}, k=${publicKey}`
})

const encryptWebPushPayload = (sub: PushSubscriptionRow, plaintext: string) =>
  tryCrypto(async () => {
    const uaPublic = fromB64url(sub.p256dh)
    const authSecret = fromB64url(sub.auth)

    const asPair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, [
      'deriveBits',
    ])
    const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', asPair.publicKey))
    const uaKey = await crypto.subtle.importKey(
      'raw',
      uaPublic,
      { name: 'ECDH', namedCurve: 'P-256' },
      false,
      [],
    )
    const sharedSecret = await crypto.subtle.deriveBits(
      { name: 'ECDH', public: uaKey },
      asPair.privateKey,
      256,
    )

    const salt = new Uint8Array(16)
    crypto.getRandomValues(salt)

    const sharedHkdf = await crypto.subtle.importKey('raw', sharedSecret, 'HKDF', false, [
      'deriveBits',
    ])
    const keyInfo = concatBytes(textBytes('WebPush: info\0'), uaPublic, asPublic)
    const prk = await crypto.subtle.deriveBits(
      { name: 'HKDF', hash: 'SHA-256', salt: authSecret, info: keyInfo },
      sharedHkdf,
      256,
    )

    const prkHkdf = await crypto.subtle.importKey('raw', prk, 'HKDF', false, ['deriveBits'])
    const [cekBits, nonceBits] = await Promise.all([
      crypto.subtle.deriveBits(
        { name: 'HKDF', hash: 'SHA-256', salt, info: textBytes('Content-Encoding: aes128gcm\0') },
        prkHkdf,
        128,
      ),
      crypto.subtle.deriveBits(
        { name: 'HKDF', hash: 'SHA-256', salt, info: textBytes('Content-Encoding: nonce\0') },
        prkHkdf,
        96,
      ),
    ])

    const aesKey = await crypto.subtle.importKey('raw', cekBits, 'AES-GCM', false, ['encrypt'])
    const padded = concatBytes(textBytes(plaintext), new Uint8Array([0x02]))
    const encrypted = new Uint8Array(
      await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv: new Uint8Array(nonceBits) },
        aesKey,
        padded,
      ),
    )

    const rs = new Uint8Array(4)
    new DataView(rs.buffer).setUint32(0, 4096, false)
    return concatBytes(salt, rs, new Uint8Array([asPublic.byteLength]), asPublic, encrypted)
  })

const isPublicHost = (host: string) =>
  host.includes('.') &&
  !host.endsWith('.local') &&
  !host.endsWith('.localhost') &&
  !/^\d+(?:\.\d+){3}$/.test(host) &&
  !host.includes(':')

const parseSubject = (baseUrl: string | null) => {
  if (baseUrl && URL.canParse(baseUrl)) {
    const parsed = new URL(baseUrl)
    if (isPublicHost(parsed.hostname)) {
      return `mailto:notifications@${parsed.hostname}`
    }
  }
  return 'mailto:notifications@blob-1.app'
}

const vapidSubject = Effect.map(Settings, settings => parseSubject(settings.publicUrl))

const sendOne = Effect.fn('WebPush.sendOne')(function* (
  sub: PushSubscriptionRow,
  body: Uint8Array,
  subject: string,
  vapid: { readonly publicKey: string; readonly privateKey: string },
) {
  const db = yield* MessengerStore
  const authHeader = yield* signVapidAuth(sub.endpoint, subject, vapid.publicKey, vapid.privateKey)
  const req = HttpClientRequest.post(sub.endpoint, {
    headers: {
      TTL: '86400',
      Urgency: 'high',
      'Content-Encoding': 'aes128gcm',
      Authorization: authHeader,
    },
    body: HttpBody.uint8Array(body, 'application/octet-stream'),
  })
  const res = yield* HttpClient.execute(req).pipe(Effect.timeout('10 seconds'))
  if (res.status === 404 || res.status === 410) {
    yield* db.deletePushSubscription(sub.endpoint)
    return false
  }
  if (res.status < 200 || res.status >= 300) {
    const detail = yield* res.text.pipe(Effect.orElseSucceed(() => ''))
    yield* Effect.logWarning('WebPush delivery failed').pipe(
      Effect.annotateLogs({
        status: res.status,
        origin: new URL(sub.endpoint).origin,
        detail,
      }),
    )
    return false
  }
  return true
})

export const sendWebPush = Effect.fn('WebPush.send')(function* (payload: PushPayload) {
  const db = yield* MessengerStore
  const subscriptions = yield* db.listPushSubscriptions()
  if (subscriptions.length === 0) return { sent: 0 }
  const vapid = yield* ensureVapid()
  const subject = yield* vapidSubject
  const plaintext = yield* encodePayload(payload)
  const results = yield* Effect.forEach(
    subscriptions,
    sub =>
      encryptWebPushPayload(sub, plaintext).pipe(
        Effect.flatMap(body => sendOne(sub, body, subject, vapid)),
        Effect.catch(err =>
          Effect.logWarning('WebPush delivery error').pipe(
            Effect.annotateLogs({
              origin: URL.canParse(sub.endpoint) ? new URL(sub.endpoint).origin : 'unknown',
              error: String(err),
            }),
            Effect.as(false),
          ),
        ),
      ),
    { concurrency: 4 },
  )
  return { sent: results.filter(Boolean).length }
})

export const readPushInactiveTimeout = Effect.fn('WebPush.readInactiveTimeout')(function* () {
  const db = yield* MessengerStore
  const [row] = yield* db.getPushInactiveTimeout()
  return row && isPushInactiveTimeout(row.seconds) ? row.seconds : defaultPushInactiveTimeout
})

export const webPushStatus = Effect.fn('WebPush.status')(function* () {
  const db = yield* MessengerStore
  const vapid = yield* ensureVapid()
  const subscriptions = yield* db.listPushSubscriptions()
  const inactiveTimeoutSeconds = yield* readPushInactiveTimeout()
  return {
    publicKey: vapid.publicKey,
    subscriptionCount: subscriptions.length,
    inactiveTimeoutSeconds,
  }
})

export const setWebPushInactiveTimeout = Effect.fn('WebPush.setInactiveTimeout')(function* (
  seconds: PushInactiveTimeout,
) {
  const db = yield* MessengerStore
  yield* db.setPushInactiveTimeout(seconds)
  return ok
})

export const subscribeWebPush = Effect.fn('WebPush.subscribe')(function* (args: {
  readonly endpoint: string
  readonly p256dh: string
  readonly auth: string
  readonly userAgent?: string | undefined
}) {
  const db = yield* MessengerStore
  yield* db.savePushSubscription(args.endpoint, args.p256dh, args.auth, yield* now)
  return ok
})

export const unsubscribeWebPush = Effect.fn('WebPush.unsubscribe')(function* (endpoint: string) {
  const db = yield* MessengerStore
  yield* db.deletePushSubscription(endpoint)
  return ok
})

export const testWebPush = Effect.fn('WebPush.test')(function* () {
  return yield* sendWebPush({
    title: 'Blob-1',
    body: 'Web Push notifications are connected.',
    url: '/',
    tag: 'blob-1-test',
  })
})
