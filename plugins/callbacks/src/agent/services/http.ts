import { Context, Effect, Layer, Option, Predicate, Schema, Stream } from 'effect'
import {
  Cookies,
  Headers as EffectHeaders,
  HttpBody,
  HttpServerError,
  HttpServerRequest,
  HttpServerResponse,
} from 'effect/http'

import type { AgentEnv } from '../api.ts'
import { PluginClient } from '../internal.ts'
import { errorMessage, toIpcError, type IpcError } from '../ipc.ts'
import { matchHttpRoutePath } from '../protocol/index.ts'
import type {
  HttpHeaders,
  HttpRequest,
  HttpRoute,
  HttpRouteParams,
  HttpReplyChunk,
  StartConfig,
} from '../protocol/index.ts'
import { Log } from './log.ts'
import { Start } from './start.ts'

export interface RouteParamsService {
  readonly values: HttpRouteParams
}

export class RouteParams extends Context.Service<RouteParams, RouteParamsService>()(
  '@blob-1/plugin-callbacks/agent/services/http/RouteParams',
) {}

export type HttpHandler = Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  Error,
  AgentEnv | HttpServerRequest.HttpServerRequest | RouteParams
>

export interface HttpRouteOptions {
  readonly auth?: HttpRoute['auth']
  readonly maxBody?: number
  readonly stream?: boolean
}

export interface HttpFileOptions {
  readonly contentType: string
  readonly headers?: EffectHeaders.Input
}

export interface HttpService {
  readonly route: (
    method: string,
    path: string,
    handler: HttpHandler,
    options?: HttpRouteOptions,
  ) => Effect.Effect<void, IpcError>
}

class FileReplyBody {
  readonly path: string
  readonly contentType: string

  constructor(path: string, contentType: string) {
    this.path = path
    this.contentType = contentType
  }
}

export class Http extends Context.Service<Http, HttpService>()(
  '@blob-1/plugin-callbacks/agent/services/http',
) {
  static readonly params = Effect.map(RouteParams, service => service.values)

  static readonly file = (path: string, options: HttpFileOptions) =>
    HttpServerResponse.raw(new FileReplyBody(path, options.contentType), {
      contentType: options.contentType,
      headers: options.headers,
    })

  static readonly route = (
    method: string,
    path: string,
    handler: HttpHandler,
    options?: HttpRouteOptions,
  ) => Effect.flatMap(Http, service => service.route(method, path, handler, options))
}

interface StoredRoute {
  readonly registration: HttpRoute
  readonly handler: HttpHandler
  readonly stream: boolean
}

export interface HttpRegistryService {
  readonly add: (route: StoredRoute) => void
  readonly registrations: () => ReadonlyArray<HttpRoute>
  readonly respond: (frame: HttpRequest) => Stream.Stream<HttpReplyChunk, never, AgentEnv>
}

export class HttpRegistry extends Context.Service<HttpRegistry, HttpRegistryService>()(
  '@blob-1/plugin-callbacks/agent/services/http/HttpRegistry',
) {}

const textEncoder = new TextEncoder()

const bytesToBase64 = (bytes: Uint8Array) => {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

const base64ToBytes = (base64: string) => {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index)
  }
  return bytes
}

const matchesRoute = (route: StoredRoute, method: string, path: string) =>
  route.registration.method === method.toUpperCase() &&
  matchHttpRoutePath(route.registration.path, path) !== undefined

const responseHeaders = (response: HttpServerResponse.HttpServerResponse) => {
  const headers: Array<[string, string]> = Object.entries(response.headers)
  for (const cookie of Cookies.toSetCookieHeaders(response.cookies)) {
    headers.push(['set-cookie', cookie])
  }
  return headers satisfies HttpHeaders
}

const fileReplyBody = (response: HttpServerResponse.HttpServerResponse) => {
  const body = response.body
  return body._tag === 'Raw' && body.body instanceof FileReplyBody ? body.body : undefined
}

const errorBody = (status: number, message: string) =>
  bytesToBase64(textEncoder.encode(JSON.stringify({ error: message })))

const errorJsonHeaders: HttpHeaders = [['content-type', 'application/json']]

const errorChunks = (status: number, message: string, stream: boolean) => {
  const first: HttpReplyChunk = stream
    ? { kind: 'stream', status, headers: errorJsonHeaders }
    : { kind: 'response', status, headers: errorJsonHeaders, body: errorBody(status, message) }
  const chunks: ReadonlyArray<HttpReplyChunk> = stream
    ? [first, errorBody(status, message)]
    : [first]
  return chunks
}

const webRequest = (frame: HttpRequest, start: StartConfig) => {
  const base = start.publicUrl ?? 'http://localhost'
  const url = new URL(frame.path, base)
  for (const [name, value] of frame.query) url.searchParams.append(name, value)
  const headers = new Headers()
  for (const [name, value] of frame.headers) headers.append(name, value)
  const init: RequestInit = { method: frame.method, headers }
  const body = base64ToBytes(frame.body)
  if (body.length > 0) init.body = body
  return { request: new Request(url, init), secure: url.protocol === 'https:' }
}

const serverRequest = (frame: HttpRequest, start: StartConfig) => {
  const input = webRequest(frame, start)
  return HttpServerRequest.fromWeb(input.request).modify({
    remoteAddress: Option.some(frame.remoteAddr),
    peerAddress: Option.some(frame.remoteAddr),
    protocol: input.secure ? 'https' : 'http',
  })
}

const rawBodyBytes = Effect.fn('rawBodyBytes')((body: HttpBody.Raw) => {
  const value = body.body
  if (Predicate.isString(value)) return Effect.succeed(textEncoder.encode(value))
  if (value instanceof Uint8Array) return Effect.succeed(value)
  if (value instanceof ArrayBuffer) return Effect.succeed(new Uint8Array(value))
  if (value instanceof Blob) {
    return Effect.promise(() => value.arrayBuffer()).pipe(
      Effect.map(buffer => new Uint8Array(buffer)),
    )
  }
  return Effect.die(new Error('Unsupported raw response body'))
})

const bufferedBodyBytes = (body: Exclude<HttpBody.HttpBody, HttpBody.Stream>) => {
  if (body._tag === 'Empty') return Effect.succeed(new Uint8Array())
  if (body._tag === 'Uint8Array') return Effect.succeed(body.body)
  if (body._tag === 'FormData') {
    return Effect.promise(() => new Response(body.formData).arrayBuffer()).pipe(
      Effect.map(buffer => new Uint8Array(buffer)),
    )
  }
  return rawBodyBytes(body)
}

const concatBytes = (chunks: Iterable<Uint8Array>) => {
  const values = [...chunks]
  const length = values.reduce((total, chunk) => total + chunk.length, 0)
  const bytes = new Uint8Array(length)
  let offset = 0
  for (const chunk of values) {
    bytes.set(chunk, offset)
    offset += chunk.length
  }
  return bytes
}

const streamBodyBytes = <E>(stream: Stream.Stream<Uint8Array, E>) =>
  Stream.runCollect(Stream.orDie(stream)).pipe(Effect.map(concatBytes))

const bodyBytes = (body: HttpBody.HttpBody) =>
  body._tag === 'Stream' ? streamBodyBytes(body.stream) : bufferedBodyBytes(body)

const bodyChunks = (response: HttpServerResponse.HttpServerResponse) => {
  const body = response.body
  if (body._tag === 'Stream') {
    return body.stream.pipe(
      Stream.filter(chunk => chunk.length > 0),
      Stream.map(bytesToBase64),
      Stream.orDie,
    )
  }
  return Stream.unwrap(
    Effect.map(bufferedBodyBytes(body), bytes =>
      bytes.length > 0 ? Stream.make(bytesToBase64(bytes)) : Stream.empty,
    ),
  )
}

const isRequestFailure = (cause: unknown) =>
  Schema.isSchemaError(cause) || HttpServerError.isHttpServerError(cause)

const failureResult = Effect.fnUntraced(function* (frame: HttpRequest, cause: unknown) {
  const status = isRequestFailure(cause) ? 400 : 500
  if (status === 500) {
    yield* Log.error(`HTTP ${frame.method} ${frame.path} failed: ${errorMessage(cause)}`).pipe(
      Effect.ignore,
    )
  }
  return { ok: false as const, status, message: errorMessage(cause) }
})

const executeRoute = (frame: HttpRequest, start: StartConfig, route: StoredRoute) =>
  route.handler.pipe(
    Effect.provideService(HttpServerRequest.HttpServerRequest, serverRequest(frame, start)),
    Effect.provideService(RouteParams, { values: frame.params }),
    Effect.map(response => ({ ok: true as const, response })),
    Effect.catch(cause => failureResult(frame, cause)),
    Effect.catchDefect(defect => failureResult(frame, defect)),
  )

const responseChunks = (
  result:
    | { readonly ok: true; readonly response: HttpServerResponse.HttpServerResponse }
    | { readonly ok: false; readonly status: number; readonly message: string },
  route: StoredRoute,
) => {
  if (!result.ok)
    return Stream.fromIterable(errorChunks(result.status, result.message, route.stream))
  const file = fileReplyBody(result.response)
  if (file !== undefined) {
    if (route.stream) {
      return Stream.fromIterable(
        errorChunks(500, 'Agent.Http.file cannot be used with the route stream option', true),
      )
    }
    const chunk: HttpReplyChunk = {
      kind: 'file',
      headers: responseHeaders(result.response),
      path: file.path,
      contentType: file.contentType,
    }
    const chunks: ReadonlyArray<HttpReplyChunk> = [chunk]
    return Stream.fromIterable(chunks)
  }
  const first: HttpReplyChunk = route.stream
    ? {
        kind: 'stream',
        status: result.response.status,
        headers: responseHeaders(result.response),
      }
    : {
        kind: 'response',
        status: result.response.status,
        headers: responseHeaders(result.response),
        body: '',
      }
  if (!route.stream) {
    return Stream.unwrap(
      Effect.map(bodyBytes(result.response.body), bytes => {
        const response: HttpReplyChunk = {
          kind: 'response',
          status: result.response.status,
          headers: responseHeaders(result.response),
          body: bytesToBase64(bytes),
        }
        const chunks: ReadonlyArray<HttpReplyChunk> = [response]
        return Stream.fromIterable(chunks)
      }),
    )
  }
  const firstChunks: ReadonlyArray<HttpReplyChunk> = [first]
  const bodies = bodyChunks(result.response).pipe(
    Stream.mapEffect(chunk => Effect.succeed<HttpReplyChunk>(chunk)),
  )
  return Stream.concat(Stream.fromIterable(firstChunks), bodies)
}

const respondWithRoutes = (routes: ReadonlyArray<StoredRoute>, frame: HttpRequest) => {
  const route = routes.find(candidate => matchesRoute(candidate, frame.method, frame.path))
  if (route === undefined) {
    return Stream.fromIterable(
      errorChunks(404, `No route registered for ${frame.method} ${frame.path}`, false),
    )
  }
  return Stream.unwrap(
    Effect.map(Start, start =>
      Stream.fromEffect(executeRoute(frame, start, route)).pipe(
        Stream.flatMap(result => responseChunks(result, route)),
      ),
    ),
  )
}

export const httpRegistryLayer = Layer.sync(HttpRegistry, () => {
  const routes: Array<StoredRoute> = []
  return HttpRegistry.of({
    add: route => {
      routes.push(route)
    },
    registrations: () => routes.map(route => route.registration),
    respond: frame => respondWithRoutes(routes, frame),
  })
})

export const httpLayer = Layer.effect(
  Http,
  Effect.gen(function* () {
    const { client } = yield* PluginClient
    const registry = yield* HttpRegistry
    const route = Effect.fn('Http.route')(function* (
      method: string,
      path: string,
      handler: HttpHandler,
      options?: HttpRouteOptions,
    ) {
      const baseRegistration = {
        method: method.toUpperCase(),
        path,
        auth: options?.auth ?? 'signed-in',
      } as const
      const registration: HttpRoute =
        options?.maxBody === undefined
          ? baseRegistration
          : { ...baseRegistration, maxBody: options.maxBody }
      const record: StoredRoute = {
        registration,
        handler,
        stream: options?.stream ?? false,
      }
      const registrations = [...registry.registrations(), registration]
      yield* client['http.register']({ routes: registrations }).pipe(Effect.mapError(toIpcError))
      registry.add(record)
    })
    return Http.of({ route })
  }),
)
