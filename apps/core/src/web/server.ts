import { BunHttpServer, BunServices } from '@effect/platform-bun'
import { Context, Effect, FileSystem, Layer, Option } from 'effect'
import { HttpClient, HttpRouter, HttpServerRequest, HttpServerResponse } from 'effect/http'

import { Access } from '../access/Access.ts'
import { PluginRuntime } from '../plugins/index.ts'
import { mcpCallbackRoute, mcpLoginRoute } from '../serve/mcp.ts'
import type { ServeServices } from '../serve/runtime.ts'
import { secretRoutes } from '../secrets/http.ts'
import type { WebApiService } from './api/types.ts'
import { avatarRoutes } from './avatarRoutes.ts'
import { sessionRoutes } from './sessionRoutes.ts'
import { staticFile } from './staticFiles.ts'
import { originOk, webSocketRoute } from './websocket.ts'

export interface WebShellOptions {
  readonly unix: string
  readonly distDir: string
  readonly publicUrl: URL | undefined
  readonly api: WebApiService
}

const empty = (status: number) => HttpServerResponse.empty({ status })

const apiOrPluginPath = (pathname: string) =>
  pathname === '/api' ||
  pathname.startsWith('/api/') ||
  pathname === '/x' ||
  pathname.startsWith('/x/')

const pluginRouteFor = (publicUrl: URL | undefined) =>
  HttpRouter.route(
    '*',
    '/x/:plugin/:agent/*',
    Effect.gen(function* () {
      const access = yield* Access
      const request = yield* HttpServerRequest.HttpServerRequest
      const params = yield* HttpRouter.params
      const authenticated = yield* access.authenticate(request.headers.cookie)
      if (
        authenticated !== undefined &&
        request.method !== 'GET' &&
        !originOk(request.headers.origin, request.headers.host, publicUrl)
      ) {
        return empty(403)
      }
      const runtime = yield* PluginRuntime
      const plugin = params.plugin
      const agent = params.agent
      const wildcard = params['*']
      if (plugin === undefined || agent === undefined) return empty(404)
      // SAFETY: BunHttpServer stores the original Web Request in the portable request's platform source slot.
      // oxlint-disable-next-line typescript/consistent-type-assertions -- HttpServerRequest exposes its platform source only as object
      const source = request.source as Request
      const input = Option.isSome(request.remoteAddress)
        ? {
            plugin,
            agent,
            wildcard: wildcard ?? '',
            request: source,
            signedIn: authenticated !== undefined,
            remoteAddr: request.remoteAddress.value,
          }
        : {
            plugin,
            agent,
            wildcard: wildcard ?? '',
            request: source,
            signedIn: authenticated !== undefined,
          }
      return yield* runtime
        .handleHttp(input)
        .pipe(Effect.map(response => HttpServerResponse.fromWeb(response)))
    }).pipe(
      Effect.catchTags({
        AccessError: () => Effect.succeed(empty(500)),
      }),
      Effect.catchCause(() => Effect.succeed(empty(500))),
    ),
  )

const staticFallbackRoute = (distDir: string) =>
  HttpRouter.route(
    '*',
    '*',
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest
      const pathname = new URL(request.url, 'http://localhost').pathname
      if (apiOrPluginPath(pathname)) return empty(404)
      if (request.method !== 'GET' && request.method !== 'HEAD') return empty(404)
      return yield* staticFile(distDir, pathname)
    }),
  )

export const webShellLayer = (
  options: WebShellOptions,
  services: Context.Context<ServeServices | HttpClient.HttpClient>,
) => {
  const app = HttpRouter.addAll([
    webSocketRoute(options.publicUrl, options.api),
    ...sessionRoutes(options.publicUrl),
    mcpLoginRoute(options.publicUrl),
    mcpCallbackRoute,
    ...avatarRoutes(options.api),
    ...secretRoutes,
    pluginRouteFor(options.publicUrl),
    staticFallbackRoute(options.distDir),
  ]).pipe(
    HttpRouter.provideRequest(Layer.mergeAll(Layer.succeedContext(services), BunServices.layer)),
  )
  const server = HttpRouter.serve(app, {
    disableLogger: true,
    disableListenLog: true,
  }).pipe(Layer.provide(BunHttpServer.layer({ unix: options.unix })))
  return Layer.effectDiscard(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      for (let attempt = 0; attempt < 100 && !(yield* fs.exists(options.unix)); attempt += 1) {
        yield* Effect.sleep(50)
      }
      yield* fs.chmod(options.unix, 0o600)
    }),
  ).pipe(Layer.provideMerge(server))
}
