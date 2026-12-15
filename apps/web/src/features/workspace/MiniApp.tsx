import { request } from '@blob-1/client/api'
import { MiniAppCall, type MiniAppSurface } from '@blob-1/contracts'
import { useAtomSubscribe, useAtomSuspense, useAtomRefresh, useAtomValue } from '@effect/atom-react'
import inter from '@fontsource-variable/inter/files/inter-latin-wght-normal.woff2?inline'
import mono from '@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2?inline'
import theme from '~/theme.css?raw'
import kit from './miniAppKit.css?raw'
import { Effect, Schema } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { useEffect, useMemo, useRef, useState } from 'react'
import { PageError } from '~/components/layout/Page'
import { AppRuntime, changeCountAtom } from '~/lib/runtime'
import { matchCached } from '~/lib/useBackgroundRefresh'
import { useWorkspace } from './workspaceState'
import sdk from './miniAppSdk.js?raw'

const isObject = Schema.is(Schema.JsonObject)
const actions = Schema.Struct({
  method: Schema.Literals(['window.minimize', 'window.close', 'window.title']),
  args: Schema.Struct({ title: Schema.optional(Schema.NonEmptyString) }),
})
const decode = Schema.decodeUnknownEffect(
  Schema.Union([
    Schema.Struct({ id: Schema.Int, ...MiniAppCall.fields }),
    Schema.Struct({ id: Schema.Int, ...actions.fields }),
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
function documentSource(html: string, ui: MiniAppSurface) {
  const params = JSON.stringify(ui.params ?? {}).replaceAll('<', '\\u003c')
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}">${frameStyles}<script>window.blob1Params=${params};
${sdk}</script>${html}`
}
interface MiniAppProps {
  readonly ui: MiniAppSurface
  readonly panelId: string
}
interface FrameProps extends MiniAppProps {
  readonly html: string
}
function AppFrame({ ui, panelId, html }: FrameProps) {
  const runtime = useAtomSuspense(AppRuntime)
  const { apply } = useWorkspace()
  const port = useRef<MessagePort | null>(null)
  useEffect(
    () => () => {
      port.current?.close()
      port.current = null
    },
    [],
  )
  useAtomSubscribe(changeCountAtom('app-kv:' + ui.id), count => {
    if (AsyncResult.isSuccess(count) && count.value) port.current?.postMessage({ change: 'kv' })
  })
  useAtomSubscribe(changeCountAtom('functions'), count => {
    if (AsyncResult.isSuccess(count) && count.value)
      port.current?.postMessage({ change: 'functions' })
  })
  const srcDoc = useMemo(() => documentSource(html, ui), [html, ui])
  const connect = (frame: HTMLIFrameElement) => {
    if (!frame.contentWindow) return
    port.current?.close()
    const { port1, port2 } = new MessageChannel()
    port.current = port1
    port1.addEventListener('message', (event: MessageEvent<unknown>) => {
      const handle = Effect.gen(function* () {
        const message = yield* decode(event.data)
        const { id, method, args } = message
        switch (method) {
          case 'window.title':
            if (args.title) apply({ action: 'rename', id: panelId, title: args.title })
            break
          case 'window.minimize':
            apply({ action: 'close', id: panelId })
            break
          case 'window.close':
            apply({ action: 'close', id: panelId })
            break
          default: {
            const result = yield* request('extensions.invoke', {
              id: ui.id,
              method,
              args,
            })
            return { id, result }
          }
        }
        return { id, result: null }
      })
      void Effect.runPromiseWith(runtime.value)(
        handle.pipe(
          Effect.match({
            onFailure: e => ({
              id: isObject(event.data) ? event.data.id : null,
              error: e.message,
            }),
            onSuccess: reply => reply,
          }),
        ),
      ).then(reply => port1.postMessage(reply))
    })
    port1.start()
    frame.contentWindow.postMessage('blob-1:connect', '*', [port2])
  }
  return (
    <iframe
      title={ui.title ?? ui.id}
      className="mini-app min-h-0 w-full flex-1 border-0"
      sandbox="allow-scripts allow-forms"
      referrerPolicy="no-referrer"
      srcDoc={srcDoc}
      onLoad={e => connect(e.currentTarget)}
    />
  )
}
export function MiniApp(props: MiniAppProps) {
  const [revision, reload] = useState(0)
  useAtomSubscribe(changeCountAtom('mini-app:' + props.ui.id), count => {
    if (AsyncResult.isSuccess(count) && count.value) reload(n => n + 1)
  })
  return <Page key={revision} {...props} />
}
function Page({ ui, panelId }: MiniAppProps) {
  const page = useMemo(() => AppRuntime.atom(request('extensions.page', { id: ui.id })), [ui.id])
  const result = useAtomValue(page)
  const refresh = useAtomRefresh(page)
  return matchCached(result, {
    onInitial: () => <p className="p-5 text-muted-foreground">Loading…</p>,
    onFailure: f => <PageError cause={f.cause} onRetry={refresh} />,
    onSuccess: ({ html }) => <AppFrame ui={ui} panelId={panelId} html={html} />,
  })
}
