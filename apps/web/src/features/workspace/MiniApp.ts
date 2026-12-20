import { Api } from '@blob-1/client/api'
import { MiniAppCall } from '@blob-1/contracts'
import inter from '@fontsource-variable/inter/files/inter-latin-wght-normal.woff2?inline'
import mono from '@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2?inline'
import { Effect, Schema, Stream } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { Command, Component, Mount, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { PageError } from '~/components/layout/Page'
import { InvalidateQueries, MiniAppPageQuery } from '~/lib/queries'
import { formatApiError } from '~/lib/runtime'
import theme from '~/theme.css?raw'

import kit from './miniAppKit.css?raw'
import sdk from './miniAppSdk.js?raw'

const isObject = Schema.is(Schema.JsonObject)
const windowActions = Schema.Struct({
  method: Schema.Literals(['window.minimize', 'window.close', 'window.title']),
  args: Schema.Struct({ title: Schema.optional(Schema.NonEmptyString) }),
})
const decodeMessage = Schema.decodeUnknownEffect(
  Schema.Union([
    Schema.Struct({ id: Schema.Int, ...MiniAppCall.fields }),
    Schema.Struct({ id: Schema.Int, ...windowActions.fields }),
  ]),
)
const policy =
  "default-src 'none'; script-src 'unsafe-inline' data: blob:; style-src 'unsafe-inline' data:; img-src data: blob:; font-src data:; media-src data: blob:; base-uri 'none'; form-action 'none'"
const frameStyles = `<style>
@font-face { font-family: 'Inter Variable'; font-weight: 100 900; src: url("${inter}") }
@font-face { font-family: 'JetBrains Mono Variable'; font-weight: 100 800; src: url("${mono}") }
@layer blob1 { ${theme}
${kit} }
</style>`

function documentSource(html: string) {
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}">${frameStyles}<script>window.blob1Params={};
${sdk}</script>${html}`
}

const AttachMiniAppFrame = Mount.make(
  'AttachMiniAppFrame',
  { args: { id: Schema.String, html: Schema.String } },
  (node: HTMLIFrameElement, initial, changes) =>
    Effect.gen(function* () {
      const api = yield* Api
      let currentId = initial.id
      let appliedHtml: string | null = null
      let port: MessagePort | null = null

      const services = yield* Effect.context<never>()
      const runPromise = Effect.runPromiseWith(services)

      const connect = () => {
        if (!node.contentWindow) return
        port?.close()
        const { port1, port2 } = new MessageChannel()
        port = port1
        port1.addEventListener('message', (event: MessageEvent<unknown>) => {
          const handle = Effect.gen(function* () {
            const message = yield* decodeMessage(event.data)
            const { id: callId, method, args } = message
            switch (method) {
              case 'window.title':
              case 'window.minimize':
              case 'window.close':
                return { id: callId, result: null }
              default: {
                const result = yield* api.request('extensions.invoke', {
                  id: currentId,
                  method,
                  args,
                })
                return { id: callId, result }
              }
            }
          })
          void runPromise(
            handle.pipe(
              Effect.match({
                onFailure: err => ({
                  id: isObject(event.data) ? event.data.id : null,
                  error: formatApiError(err),
                }),
                onSuccess: reply => reply,
              }),
            ),
          ).then(reply => port1.postMessage(reply))
        })
        port1.start()
        node.contentWindow.postMessage('blob-1:connect', '*', [port2])
      }

      const onLoad = () => connect()

      yield* Effect.acquireRelease(
        Effect.sync(() => {
          node.addEventListener('load', onLoad)
        }),
        () =>
          Effect.sync(() => {
            node.removeEventListener('load', onLoad)
            port?.close()
            port = null
          }),
      )

      yield* api.changes.pipe(
        Stream.runForEach(change =>
          Effect.sync(() => {
            if (!port) return
            if (change.type === 'resync' || change.topic === 'app-kv:' + currentId) {
              port.postMessage({ change: 'kv' })
            }
            if (change.type === 'resync' || change.topic === 'functions') {
              port.postMessage({ change: 'functions' })
            }
          }),
        ),
        Effect.forkScoped,
      )

      yield* Stream.runForEach(changes, next =>
        Effect.sync(() => {
          currentId = next.id
          if (next.html !== appliedHtml) {
            appliedHtml = next.html
            node.srcdoc = documentSource(next.html)
          }
        }),
      )

      return Component.noop
    }),
)

const MiniAppMessage = UiSchema.TaggedEnum({
  ReloadRequested: {},
})

export const MiniApp = Html.component({
  name: 'MiniApp',
  props: Schema.Struct({
    id: Schema.String,
    title: Schema.String,
  }),
  model: Schema.Null,
  message: MiniAppMessage,
  queries: {
    page: {
      query: MiniAppPageQuery,
      args: ({ props }) => ({ id: props.id }),
    },
  },
}).make({
  init: () => null,
  update: {
    ReloadRequested: $ =>
      $.run(InvalidateQueries.make({ keys: ['mini-app:' + $.props.id] }).pipe(Command.asNoop)),
  },
  view: h => {
    const page = h.queries.page
    if (AsyncResult.isInitial(page)) {
      return h.div.class('flex min-h-0 flex-1')
    }
    if (AsyncResult.isFailure(page)) {
      const error = AsyncResult.error(page)
      const message =
        error._tag === 'Some' ? formatApiError(error.value) : 'Failed to load extension UI'
      return h.div.class('p-5').children(PageError(h, message, MiniAppMessage.ReloadRequested()))
    }
    return h.iframe
      .attrs({
        title: h.props.title,
        sandbox: 'allow-scripts allow-forms',
        referrerpolicy: 'no-referrer',
      })
      .class('mini-app min-h-0 w-full flex-1 transform-gpu border-0')
      .onMount(AttachMiniAppFrame({ id: h.props.id, html: page.value.html }))
  },
})
