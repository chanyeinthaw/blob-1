import { request } from '@blob-1/client/api'
import { MiniAppCall } from '@blob-1/contracts'
import { useAtomRefresh, useAtomSubscribe, useAtomSuspense, useAtomValue } from '@effect/atom-react'
import inter from '@fontsource-variable/inter/files/inter-latin-wght-normal.woff2?inline'
import mono from '@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2?inline'
import { Effect, Schema } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { useEffect, useMemo, useRef, useState } from 'react'

import { PageError } from '~/components/layout/Page'
import { AppRuntime, changeCountAtom } from '~/lib/runtime'
import { matchCached } from '~/lib/useBackgroundRefresh'
import theme from '~/theme.css?raw'
import kit from './miniAppKit.css?raw'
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

function documentSource(html: string) {
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}">${frameStyles}<script>window.blob1Params={};
${sdk}</script>${html}`
}

interface MiniAppProps {
  readonly id: string
  readonly title: string
  readonly onTitle?: ((title: string) => void) | undefined
}

interface FrameProps extends MiniAppProps {
  readonly html: string
}

function AppFrame({ id, title, onTitle, html }: FrameProps) {
  const runtime = useAtomSuspense(AppRuntime)
  const port = useRef<MessagePort | null>(null)
  const onTitleRef = useRef(onTitle)
  useEffect(() => {
    onTitleRef.current = onTitle
  }, [onTitle])

  useEffect(
    () => () => {
      port.current?.close()
      port.current = null
    },
    [],
  )
  useAtomSubscribe(changeCountAtom('app-kv:' + id), count => {
    if (AsyncResult.isSuccess(count) && count.value) port.current?.postMessage({ change: 'kv' })
  })
  useAtomSubscribe(changeCountAtom('functions'), count => {
    if (AsyncResult.isSuccess(count) && count.value)
      port.current?.postMessage({ change: 'functions' })
  })
  const srcDoc = useMemo(() => documentSource(html), [html])

  const connect = (frame: HTMLIFrameElement) => {
    if (!frame.contentWindow) return
    port.current?.close()
    const { port1, port2 } = new MessageChannel()
    port.current = port1
    port1.addEventListener('message', (event: MessageEvent<unknown>) => {
      const handle = Effect.gen(function* () {
        const message = yield* decode(event.data)
        const { id: callId, method, args } = message
        switch (method) {
          case 'window.title':
            if (args.title) onTitleRef.current?.(args.title)
            break
          case 'window.minimize':
          case 'window.close':
            break
          default: {
            const result = yield* request('extensions.invoke', {
              id,
              method,
              args,
            })
            return { id: callId, result }
          }
        }
        return { id: callId, result: null }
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
      title={title}
      className="mini-app min-h-0 w-full flex-1 border-0"
      sandbox="allow-scripts allow-forms"
      referrerPolicy="no-referrer"
      srcDoc={srcDoc}
      onLoad={e => connect(e.currentTarget)}
    />
  )
}

/** Sandboxed iframe host for an extension Settings UI. */
export function MiniApp(props: MiniAppProps) {
  const [revision, reload] = useState(0)
  useAtomSubscribe(changeCountAtom('mini-app:' + props.id), count => {
    if (AsyncResult.isSuccess(count) && count.value) reload(n => n + 1)
  })
  return <MiniAppPage key={revision} {...props} />
}

function MiniAppPage(props: MiniAppProps) {
  const page = useMemo(
    () => AppRuntime.atom(request('extensions.page', { id: props.id })),
    [props.id],
  )
  const result = useAtomValue(page)
  const refresh = useAtomRefresh(page)
  return matchCached(result, {
    onInitial: () => <p className="p-5 text-muted-foreground">Loading…</p>,
    onFailure: f => (
      <div className="p-5">
        <PageError cause={f.cause} onRetry={refresh} />
      </div>
    ),
    onSuccess: ({ html }) => <AppFrame {...props} html={html} />,
  })
}
