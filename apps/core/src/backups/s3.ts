import { checksum } from './snapshot.ts'
import { DateTime, Effect, Redacted, Stream } from 'effect'
import { Mac } from 'effect/crypto'
import { Hex, Xml } from 'effect/encoding'
import { HttpBody, HttpClient, HttpClientRequest, HttpClientResponse } from 'effect/http'
import type { BackupObject } from '@blob-1/contracts'
import { bytes } from '../shared/encoding.ts'
import { problem } from '../shared/services.ts'
import { sha } from '../shared/crypto.ts'

export interface Bucket {
  endpoint: string
  bucket: string
  region: string
  accessKeyId: string
  secret: Redacted.Redacted<string>
  pathStyle: boolean
  prefix: string
}
const encode = (value: string) =>
  encodeURIComponent(value).replace(
    /[!'()*]/g,
    c => '%' + c.charCodeAt(0).toString(16).toUpperCase(),
  )
export const timestamp = DateTime.now.pipe(
  Effect.map(dt => DateTime.formatIso(dt).replace(/[-:]/g, '').slice(0, 15) + 'Z'),
)
const sign = Effect.fn('S3.sign')(function* (
  config: Bucket,
  url: URL,
  method: string,
  hash: string,
) {
  const mac = yield* Mac.Mac
  const stamp = yield* timestamp
  const day = stamp.slice(0, 8)
  const scope = [day, config.region, 's3', 'aws4_request']
  const canonicalHeaders = `host:${url.host}\nx-amz-content-sha256:${hash}\nx-amz-date:${stamp}\n`
  const names = 'host;x-amz-content-sha256;x-amz-date'
  const request = [method, url.pathname, url.search.slice(1), canonicalHeaders, names, hash].join(
    '\n',
  )
  const toSign = [
    'AWS4-HMAC-SHA256',
    stamp,
    scope.join('/'),
    Hex.encode(yield* sha(bytes(request))),
  ].join('\n')
  let k: Uint8Array = bytes('AWS4' + Redacted.value(config.secret))
  for (const part of [...scope, toSign])
    k = yield* mac.sign(yield* Mac.key(Mac.hmacSha256, k), bytes(part))
  return {
    'x-amz-date': stamp,
    'x-amz-content-sha256': hash,
    authorization: `AWS4-HMAC-SHA256 Credential=${config.accessKeyId}/${scope.join('/')}, SignedHeaders=${names}, Signature=${Hex.encode(k)}`,
  }
})
export const send = Effect.fn('S3.send')(function* (
  config: Bucket,
  method: 'GET' | 'PUT' | 'DELETE',
  key: string,
  file?: string,
  query = '',
) {
  const url = new URL(config.endpoint)
  if (!config.pathStyle) url.hostname = config.bucket + '.' + url.hostname
  const base =
    url.pathname.replace(/\/+$/, '') + (config.pathStyle ? '/' + encode(config.bucket) : '')
  url.pathname = base + '/' + key.split('/').map(encode).join('/')
  url.search = query
  const hash = file ? yield* checksum(file) : Hex.encode(yield* sha(new Uint8Array()))
  const headers = yield* sign(config, url, method, hash)
  const request = HttpClientRequest.make(method)(url, { headers })
  const response = yield* HttpClient.execute(
    file ? HttpClientRequest.setBody(request, HttpBody.raw(Bun.file(file))) : request,
  ).pipe(Effect.flatMap(HttpClientResponse.filterStatusOk), Effect.timeout('120 seconds'))
  return yield* response.text
})
const parseList = Effect.fn('S3.parseList')(function* (xml: string) {
  let value = '',
    key = '',
    size = 0,
    lastModified: string | null = null,
    continuation = ''
  const objects: BackupObject[] = []
  const events = yield* Stream.make(xml).pipe(
    Stream.pipeThroughChannel(Xml.decodeString()),
    Stream.runCollect,
  )
  for (const e of events) {
    if (e._tag === 'StartElement') {
      value = ''
    }
    if (e._tag === 'Text') value += e.text
    if (e._tag !== 'EndElement') continue
    switch (e.name) {
      case 'Contents':
        objects.push({ key, size, lastModified })
        key = ''
        size = 0
        lastModified = null
        break
      case 'Key':
        key = value
        break
      case 'Size':
        size = Number(value)
        break
      case 'LastModified':
        lastModified = value
        break
      case 'NextContinuationToken':
        continuation = value
        break
    }
  }
  return { objects, continuation }
})
export const list = Effect.fn('S3.list')(function* (config: Bucket) {
  const objects: BackupObject[] = []
  let cursor = ''
  do {
    const query =
      (cursor ? 'continuation-token=' + encode(cursor) + '&' : '') +
      'list-type=2&prefix=' +
      encode(config.prefix)
    const page = yield* parseList(yield* send(config, 'GET', '', undefined, query))
    for (const item of page.objects) {
      if (
        item.key.startsWith(config.prefix) &&
        /^blob-1-backup-\d{8}T\d{6}Z(?:-[\da-f]{8})?\.tar\.gz\.enc$/.test(
          item.key.slice(config.prefix.length),
        )
      )
        objects.push(item)
    }
    if (cursor && cursor === page.continuation)
      return yield* problem('Repeated S3 continuation token')
    cursor = page.continuation
  } while (cursor)
  return objects.toSorted((a, b) => b.key.localeCompare(a.key))
})
