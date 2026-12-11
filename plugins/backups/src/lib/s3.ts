import { BunCrypto } from '@effect/platform-bun'
import { Clock, DateTime, Effect, Schema } from 'effect'
import { Digest, Mac } from 'effect/crypto'
import { Hex } from 'effect/encoding'
import {
  FetchHttpClient,
  HttpBody,
  HttpClient,
  HttpClientError,
  HttpClientRequest,
} from 'effect/http'

class S3Error extends Schema.TaggedError<S3Error, { readonly brand: unique symbol }>()('S3Error', {
  message: Schema.String,
}) {}

export interface S3Config {
  readonly endpoint: string
  readonly region: string
  readonly bucket: string
  readonly prefix: string
  readonly accessKeyId: string
  readonly secretAccessKey: string
  readonly pathStyle: boolean
}

export interface S3Object {
  readonly key: string
  readonly size: number
  readonly lastModified?: string
}

export interface S3Client {
  readonly testConnection: Effect.Effect<void, S3Error>
  readonly putObject: (
    key: string,
    body: Uint8Array,
    contentType: string,
  ) => Effect.Effect<void, S3Error>
  readonly getObject: (key: string) => Effect.Effect<Uint8Array, S3Error>
  readonly listObjects: (prefix: string) => Effect.Effect<ReadonlyArray<S3Object>, S3Error>
  readonly deleteObject: (key: string) => Effect.Effect<void, S3Error>
}

const s3Error = (message: string) => new S3Error({ message })
const httpErrorMessage = (error: HttpClientError.HttpClientError) => {
  const cause = 'cause' in error.reason ? error.reason.cause : undefined
  if (cause instanceof Error) return cause.message
  return cause === undefined ? error.message : String(cause)
}
const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder()
const strictTextDecoder = new TextDecoder('utf-8', { fatal: true })

export const normalizePrefix = (prefix: string) => {
  const trimmed = prefix.replace(/^\/+|\/+$/gu, '')
  return trimmed === '' ? '' : `${trimmed}/`
}

const unreserved = (byte: number) =>
  (byte >= 65 && byte <= 90) ||
  (byte >= 97 && byte <= 122) ||
  (byte >= 48 && byte <= 57) ||
  byte === 45 ||
  byte === 95 ||
  byte === 46 ||
  byte === 126

const encodeBytes = (text: string, keepSlash: boolean) => {
  let out = ''
  for (const byte of textEncoder.encode(text)) {
    if (unreserved(byte)) out += String.fromCharCode(byte)
    else if (keepSlash && byte === 47) out += '/'
    else out += `%${byte.toString(16).toUpperCase().padStart(2, '0')}`
  }
  return out
}

const encodePath = (text: string) => encodeBytes(text, true)
const encodeComponent = (text: string) => encodeBytes(text, false)

const canonicalQuery = (query: ReadonlyArray<readonly [string, string]>) =>
  query
    .map(([name, value]) => [encodeComponent(name), encodeComponent(value)] as const)
    .toSorted(([leftName, leftValue], [rightName, rightValue]) => {
      if (leftName !== rightName) return leftName < rightName ? -1 : 1
      if (leftValue === rightValue) return 0
      return leftValue < rightValue ? -1 : 1
    })
    .map(([name, value]) => `${name}=${value}`)
    .join('&')

const normalizeHeaderValue = (value: string) => value.trim().split(/\s+/u).join(' ')
const sha256Hex = Effect.fnUntraced(
  function* (body: Uint8Array) {
    const digest = yield* Digest.Digest
    return yield* digest.digestHex(Digest.sha256, body)
  },
  effect => effect.pipe(Effect.provide(BunCrypto.layerDigest)),
)

const hmacSha256 = Effect.fnUntraced(
  function* (key: Uint8Array, message: string) {
    const mac = yield* Mac.Mac
    const macKey = yield* Mac.key(Mac.hmacSha256, key).pipe(Effect.orDie)
    return yield* mac.sign(macKey, textEncoder.encode(message)).pipe(Effect.orDie)
  },
  effect => effect.pipe(Effect.provide(BunCrypto.layerMac)),
)

const padUtc = (value: number) => String(value).padStart(2, '0')

const amzTimestamp = (epochMilliseconds: number) => {
  const parts = DateTime.toPartsUtc(DateTime.makeUnsafe(epochMilliseconds))
  const date = `${parts.year}${padUtc(parts.month)}${padUtc(parts.day)}`
  return `${date}T${padUtc(parts.hour)}${padUtc(parts.minute)}${padUtc(parts.second)}Z`
}

const signV4 = Effect.fn('S3.signV4')(function* (input: {
  readonly method: string
  readonly canonicalUri: string
  readonly canonicalQuery: string
  readonly headers: ReadonlyArray<readonly [string, string]>
  readonly payloadHash: string
  readonly region: string
  readonly accessKeyId: string
  readonly secretAccessKey: string
  readonly amzDate: string
}) {
  const headers = input.headers.toSorted(([left], [right]) =>
    left < right ? -1 : left === right ? 0 : 1,
  )
  const canonicalHeaders = headers
    .map(([name, value]) => `${name}:${normalizeHeaderValue(value)}\n`)
    .join('')
  const signedHeaders = headers.map(([name]) => name).join(';')
  const canonicalRequest = [
    input.method,
    input.canonicalUri,
    input.canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    input.payloadHash,
  ].join('\n')
  const date = input.amzDate.slice(0, 8)
  const scope = `${date}/${input.region}/s3/aws4_request`
  const canonicalHash = yield* sha256Hex(textEncoder.encode(canonicalRequest))
  const stringToSign = ['AWS4-HMAC-SHA256', input.amzDate, scope, canonicalHash].join('\n')
  const kDate = yield* hmacSha256(textEncoder.encode(`AWS4${input.secretAccessKey}`), date)
  const kRegion = yield* hmacSha256(kDate, input.region)
  const kService = yield* hmacSha256(kRegion, 's3')
  const kSigning = yield* hmacSha256(kService, 'aws4_request')
  const signatureBytes = yield* hmacSha256(kSigning, stringToSign)
  const signature = Hex.encode(signatureBytes)
  return `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`
})

const xmlElements = (xml: string, tag: string) => {
  const open = `<${tag}>`
  const close = `</${tag}>`
  const out: Array<string> = []
  let offset = 0
  while (offset < xml.length) {
    const found = xml.indexOf(open, offset)
    if (found === -1) break
    const start = found + open.length
    const end = xml.indexOf(close, start)
    if (end === -1) break
    out.push(xml.slice(start, end))
    offset = end + close.length
  }
  return out
}

const xmlText = (xml: string, tag: string) => xmlElements(xml, tag)[0]

// oxlint-disable-next-line eslint/complexity -- faithful port of Rust's predefined and numeric XML entity decoder.
const xmlEntity = (entity: string, body: string) => {
  if (body === 'amp') return '&'
  if (body === 'lt') return '<'
  if (body === 'gt') return '>'
  if (body === 'quot') return '"'
  if (body === 'apos') return "'"
  const hex = body.startsWith('#x') || body.startsWith('#X') ? body.slice(2) : undefined
  const decimal = hex === undefined && body.startsWith('#') ? body.slice(1) : undefined
  const validHex = hex !== undefined && /^[0-9a-fA-F]+$/u.test(hex)
  const validDecimal = decimal !== undefined && /^\d+$/u.test(decimal)
  const code = validHex
    ? Number.parseInt(hex, 16)
    : validDecimal
      ? Number.parseInt(decimal, 10)
      : Number.NaN
  const character =
    Number.isInteger(code) && code >= 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff)
      ? String.fromCodePoint(code)
      : undefined
  return character ?? entity
}

const xmlUnescape = (text: string) => {
  if (!text.includes('&')) return text
  return text.replace(/&([^;]+);/gu, xmlEntity)
}

const decodeUtf8 = (bytes: Uint8Array, message: string) =>
  Effect.try({
    try: () => strictTextDecoder.decode(bytes),
    catch: () => s3Error(message),
  })

const parseListObjects = (xml: string) => {
  const objects: Array<S3Object> = []
  for (const block of xmlElements(xml, 'Contents')) {
    const keyText = xmlText(block, 'Key')
    const sizeText = xmlText(block, 'Size')
    const size =
      sizeText === undefined || !/^\d+$/u.test(sizeText.trim())
        ? Number.NaN
        : Number(sizeText.trim())
    if (keyText === undefined) return Effect.fail(s3Error('S3 object entry is missing <Key>'))
    if (!Number.isSafeInteger(size)) {
      return Effect.fail(s3Error('S3 object entry has an invalid <Size>'))
    }
    const lastModifiedText = xmlText(block, 'LastModified')
    objects.push(
      lastModifiedText === undefined
        ? { key: xmlUnescape(keyText), size }
        : { key: xmlUnescape(keyText), size, lastModified: xmlUnescape(lastModifiedText) },
    )
  }
  const truncated = xmlText(xml, 'IsTruncated')?.trim() === 'true'
  const nextText = xmlText(xml, 'NextContinuationToken')
  return Effect.succeed(
    nextText === undefined
      ? { objects, truncated }
      : { objects, truncated, next: xmlUnescape(nextText) },
  )
}

const parseListBucketResult = Effect.fn('S3.parseListBucketResult')(function* (xml: string) {
  let root = xml.trimStart()
  if (root.startsWith('<?xml')) {
    const end = root.indexOf('?>')
    if (end === -1) {
      return yield* s3Error('S3 response is not a ListBucketResult XML document')
    }
    root = root.slice(end + 2).trimStart()
  }
  const rest = root.startsWith('<ListBucketResult')
    ? root.slice('<ListBucketResult'.length)
    : undefined
  const validRoot =
    rest !== undefined &&
    (rest.startsWith('>') ||
      rest.startsWith(' ') ||
      rest.startsWith('\t') ||
      rest.startsWith('\n') ||
      rest.startsWith('\r')) &&
    xml.includes('</ListBucketResult>')
  if (!validRoot) {
    return yield* s3Error('S3 response is not a ListBucketResult XML document')
  }
  return yield* parseListObjects(xml)
})

const validateEndpoint = (rawEndpoint: string) => {
  try {
    const endpoint = new URL(rawEndpoint.trim())
    if (endpoint.protocol !== 'http:' && endpoint.protocol !== 'https:') {
      return Effect.fail(s3Error(`S3 endpoint must be an http(s) URL, got '${rawEndpoint}'`))
    }
    if (
      endpoint.host === '' ||
      endpoint.username !== '' ||
      endpoint.password !== '' ||
      endpoint.search !== '' ||
      endpoint.hash !== ''
    ) {
      return Effect.fail(
        s3Error(`S3 endpoint '${rawEndpoint}' must be a bare http(s)://host[:port][/path] URL`),
      )
    }
    return Effect.succeed(endpoint)
  } catch {
    return Effect.fail(s3Error(`invalid S3 endpoint '${rawEndpoint}'`))
  }
}

export const openS3Client = Effect.fn('S3.open')(
  function* (input: S3Config) {
    if (input.bucket.trim() === '') return yield* s3Error('S3 bucket must not be empty')
    const endpoint = yield* validateEndpoint(input.endpoint)
    const config: S3Config = {
      ...input,
      endpoint: input.endpoint.trim(),
      region: input.region.trim() === '' ? 'auto' : input.region.trim(),
      bucket: input.bucket.trim(),
    }
    const http = (yield* HttpClient.HttpClient).pipe(HttpClient.timeout(300_000))

    const target = (key: string) => {
      const hostPort =
        endpoint.port === '' ? endpoint.hostname : `${endpoint.hostname}:${endpoint.port}`
      const base = endpoint.pathname.replace(/\/+$/u, '')
      const encoded = encodePath(key)
      const host = config.pathStyle ? hostPort : `${config.bucket}.${hostPort}`
      const path = config.pathStyle ? `${base}/${config.bucket}/${encoded}` : `${base}/${encoded}`
      return { url: `${endpoint.protocol}//${host}${path}`, host, path }
    }

    const send = Effect.fn('S3.send')(function* (
      method: 'GET' | 'PUT' | 'DELETE',
      key: string,
      query: ReadonlyArray<readonly [string, string]>,
      body: Uint8Array,
      contentType: string | undefined,
    ) {
      const requestTarget = target(key)
      const queryText = canonicalQuery(query)
      const url = queryText === '' ? requestTarget.url : `${requestTarget.url}?${queryText}`
      const amzDate = amzTimestamp(yield* Clock.currentTimeMillis)
      const payloadHash = yield* sha256Hex(body)
      const authorization = yield* signV4({
        method,
        canonicalUri: requestTarget.path,
        canonicalQuery: queryText,
        headers: [
          ['host', requestTarget.host],
          ['x-amz-content-sha256', payloadHash],
          ['x-amz-date', amzDate],
        ],
        payloadHash,
        region: config.region,
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
        amzDate,
      })
      const unsignedHeaders = {
        'x-amz-date': amzDate,
        'x-amz-content-sha256': payloadHash,
        authorization,
      }
      const headers =
        contentType === undefined
          ? unsignedHeaders
          : { ...unsignedHeaders, 'content-type': contentType }
      const request =
        method === 'GET'
          ? HttpClientRequest.get(url, { headers })
          : method === 'PUT'
            ? HttpClientRequest.put(url, {
                headers,
                body: HttpBody.raw(new Blob([new Uint8Array(body)]), { contentType }),
              })
            : HttpClientRequest.delete(url, {
                headers,
                body: HttpBody.raw(new Blob([new Uint8Array(body)]), { contentType }),
              })
      const response = yield* http
        .execute(request)
        .pipe(
          Effect.mapError(
            error =>
              new S3Error({ message: `S3 ${method} request failed: ${httpErrorMessage(error)}` }),
          ),
        )
      const bytes = yield* response.arrayBuffer.pipe(
        Effect.map(buffer => new Uint8Array(buffer)),
        Effect.mapError(
          error =>
            new S3Error({
              message: `S3 ${method} response read failed: ${httpErrorMessage(error)}`,
            }),
        ),
      )
      if (response.status < 200 || response.status >= 300) {
        const snippet = textDecoder.decode(bytes).slice(0, 500)
        const what = key === '' ? 'bucket' : `'${key}'`
        return yield* s3Error(`S3 ${method} ${what} failed: HTTP ${response.status}: ${snippet}`)
      }
      return bytes
    })

    const listObjects = Effect.fn('S3.listObjects')(function* (prefix: string) {
      const objects: Array<S3Object> = []
      let token: string | undefined
      for (;;) {
        const query: Array<readonly [string, string]> = [
          ['list-type', '2'],
          ['prefix', prefix],
          ['max-keys', '1000'],
        ]
        if (token !== undefined) query.push(['continuation-token', token])
        const body = yield* send('GET', '', query, new Uint8Array(), undefined)
        const xml = yield* decodeUtf8(body, 'S3 ListObjectsV2 returned invalid UTF-8')
        const page = yield* parseListBucketResult(xml)
        objects.push(...page.objects)
        if (!page.truncated) return objects
        if (page.next === undefined) {
          return yield* s3Error('S3 ListObjectsV2 is truncated but returned no continuation token')
        }
        token = page.next
      }
    })

    return {
      testConnection: Effect.gen(function* () {
        const body = yield* send(
          'GET',
          '',
          [
            ['list-type', '2'],
            ['prefix', normalizePrefix(config.prefix)],
            ['max-keys', '1'],
          ],
          new Uint8Array(),
          undefined,
        )
        const xml = yield* decodeUtf8(body, 'S3 connection test returned invalid UTF-8')
        yield* parseListBucketResult(xml)
      }),
      putObject: (key, body, contentType) =>
        send('PUT', key, [], body, contentType).pipe(Effect.asVoid),
      getObject: key => send('GET', key, [], new Uint8Array(), undefined),
      listObjects,
      deleteObject: key => send('DELETE', key, [], new Uint8Array(), undefined).pipe(Effect.asVoid),
    } satisfies S3Client
  },
  effect => effect.pipe(Effect.provide(FetchHttpClient.layer)),
)
