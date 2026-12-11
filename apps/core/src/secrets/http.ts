import { Effect, Result, Schema } from 'effect'
import { HttpRouter, HttpServerRequest, HttpServerResponse } from 'effect/http'

import { PendingEvents } from '../loops/PendingEvents.ts'
import { PluginSecretsHook } from './PluginSecrets.ts'
import { SecretsStore } from './store.ts'
import { hashToken } from './tokens.ts'
import type { SecretRequest } from './types.ts'

const MAX_SECRET_BYTES = 64 * 1024

class BodyReadError extends Schema.TaggedError<BodyReadError, { readonly brand: unique symbol }>()(
  'BodyReadError',
  {},
) {}

const escapeHtml = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

const attribute = (value: string) => escapeHtml(value).replaceAll('"', '&quot;')

const secretPage = (status: number, title: string, body: string) => {
  const escapedTitle = escapeHtml(title)
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapedTitle}</title><style>body{font-family:system-ui,sans-serif;max-width:28rem;margin:4rem auto;padding:0 1rem;color:#111}h1{font-size:1.1rem}input{width:100%;box-sizing:border-box;padding:.6rem .9rem;border:1px solid #ccc;border-radius:999px;font:inherit}textarea{width:100%;box-sizing:border-box;padding:.75rem 1rem;border:1px solid #ccc;border-radius:1rem;font:.9rem ui-monospace,monospace;resize:vertical}button{margin-top:.75rem;padding:.55rem 1.2rem;border:0;border-radius:999px;background:#111;color:#fff;font:inherit;cursor:pointer}p{color:#555}</style></head><body><h1>${escapedTitle}</h1>${body}</body></html>`
  return new Response(html, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
      'content-security-policy':
        "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    },
  })
}

const secretGone = () =>
  secretPage(404, 'Link expired', '<p>This link has expired or was already used.</p>')

const secretFormPage = (status: number, request: SecretRequest, error: string | undefined) => {
  const title = request.label ?? request.name
  const errorHtml = error === undefined ? '' : `<p>${escapeHtml(error)}</p>`
  return secretPage(
    status,
    title,
    `${errorHtml}<form method="post"><input type="password" name="value" aria-label="${attribute(request.name)}" autocomplete="off" autofocus required><button type="submit">Save</button></form>`,
  )
}

const emptyResponse = (status: number) => new Response(null, { status })

const tokenFromPath = (request: Request, prefix: '/secret/' | '/reveal/') => {
  const pathname = new URL(request.url).pathname
  if (!pathname.startsWith(prefix)) return undefined
  const encoded = pathname.slice(prefix.length)
  if (encoded === '' || encoded.includes('/')) return undefined
  try {
    return decodeURIComponent(encoded)
  } catch {
    return undefined
  }
}

const readCappedBody = (request: Request, maximum: number) =>
  Effect.tryPromise({
    try: async () => {
      if (request.body === null) return new Uint8Array()
      const reader = request.body.getReader()
      const chunks: Array<Uint8Array> = []
      let length = 0
      for (;;) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- request body chunks must be concatenated in arrival order
        const { done, value } = await reader.read()
        if (done) break
        chunks.push(value)
        length += value.byteLength
        if (length > maximum) {
          // oxlint-disable-next-line eslint/no-await-in-loop -- cancellation must complete before the size error is raised
          await reader.cancel()
          throw new Error('request body too large')
        }
      }
      const bytes = new Uint8Array(length)
      let offset = 0
      for (const chunk of chunks) {
        bytes.set(chunk, offset)
        offset += chunk.byteLength
      }
      return bytes
    },
    catch: () => new BodyReadError(),
  })

const formValue = (bytes: Uint8Array) => {
  const params = new URLSearchParams(new TextDecoder('utf-8').decode(bytes))
  return params.get('value') ?? ''
}

const withInternalError = <E, R>(effect: Effect.Effect<Response, E, R>) =>
  effect.pipe(Effect.orElseSucceed(() => emptyResponse(500)))

const secretForm = Effect.fn('secretForm')(function* (request: Request) {
  const token = tokenFromPath(request, '/secret/')
  if (token === undefined) return secretGone()
  const store = yield* SecretsStore
  const secretRequest = yield* store.request(yield* hashToken(token))
  if (secretRequest === undefined) return secretGone()
  return secretFormPage(200, secretRequest, undefined)
}, withInternalError)

const secretSubmit = Effect.fn('secretSubmit')(function* (request: Request) {
  const token = tokenFromPath(request, '/secret/')
  if (token === undefined) return secretGone()
  const store = yield* SecretsStore
  const tokenHash = yield* hashToken(token)
  const secretRequest = yield* store.request(tokenHash)
  if (secretRequest === undefined) return secretGone()

  const body = yield* readCappedBody(request, MAX_SECRET_BYTES).pipe(Effect.result)
  if (Result.isFailure(body)) return emptyResponse(413)
  const value = formValue(body.success)
  if (value.trim() === '') {
    return secretFormPage(400, secretRequest, 'Enter a value.')
  }

  const fulfilled = yield* store.fulfillRequest(tokenHash, value)
  if (fulfilled === undefined) return secretGone()
  if (fulfilled.plugin !== undefined) {
    const hook = yield* PluginSecretsHook
    yield* hook.onPluginSecretChanged(fulfilled.plugin, fulfilled.agentId)
  }
  const events = yield* PendingEvents
  yield* events.wake(fulfilled.agentId)
  return secretPage(200, 'Saved', '<p>You can close this page.</p>')
}, withInternalError)

const revealForm = Effect.fn('revealForm')(function* (request: Request) {
  const token = tokenFromPath(request, '/reveal/')
  if (token === undefined) return secretGone()
  const store = yield* SecretsStore
  const share = yield* store.share(yield* hashToken(token))
  if (share === undefined) return secretGone()
  return secretPage(
    200,
    share.label ?? share.name,
    '<form method="post"><button type="submit">Reveal</button></form>',
  )
}, withInternalError)

const lineCount = (value: string) => {
  if (value === '') return 0
  const newlines = value.match(/\n/g)?.length ?? 0
  return newlines + (value.endsWith('\n') ? 0 : 1)
}

const revealSubmit = Effect.fn('revealSubmit')(function* (request: Request) {
  const token = tokenFromPath(request, '/reveal/')
  if (token === undefined) return secretGone()
  const store = yield* SecretsStore
  const tokenHash = yield* hashToken(token)
  const share = yield* store.share(tokenHash)
  if (share === undefined) return secretGone()
  const revealed = yield* store.revealShare(tokenHash)
  if (revealed === undefined) return secretGone()
  const events = yield* PendingEvents
  yield* events.wake(revealed.agentId)
  const rows = Math.min(20, Math.max(1, lineCount(revealed.value)))
  return secretPage(
    200,
    share.label ?? share.name,
    `<textarea readonly rows="${rows}" aria-label="${attribute(share.name)}" autofocus>\n${escapeHtml(revealed.value)}</textarea>`,
  )
}, withInternalError)

const sourceRequest = Effect.map(HttpServerRequest.HttpServerRequest, request => {
  // SAFETY: BunHttpServer stores the original Web Request in the portable request's platform source slot.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- HttpServerRequest exposes its platform source only as object
  return request.source as Request
})

const secretRoute = (
  method: 'GET' | 'POST',
  path: '/secret/:token' | '/reveal/:token',
  handler: (
    request: Request,
  ) => Effect.Effect<Response, never, SecretsStore | PendingEvents | PluginSecretsHook>,
) =>
  HttpRouter.route(
    method,
    path,
    Effect.gen(function* () {
      const request = yield* sourceRequest
      const response = yield* handler(request)
      return HttpServerResponse.fromWeb(response)
    }),
  )

export const secretRoutes = [
  secretRoute('GET', '/secret/:token', secretForm),
  secretRoute('POST', '/secret/:token', secretSubmit),
  secretRoute('GET', '/reveal/:token', revealForm),
  secretRoute('POST', '/reveal/:token', revealSubmit),
]
