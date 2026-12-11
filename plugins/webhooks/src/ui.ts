import { Schema } from 'effect'

const WebhookEntry = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  enabled: Schema.Boolean,
  createdAt: Schema.Finite,
  lastTriggeredAt: Schema.NullOr(Schema.Finite),
})
type WebhookEntry = typeof WebhookEntry.Type

const WebhooksResponse = Schema.Struct({
  webhooks: Schema.Array(WebhookEntry),
})
const decodeWebhooksResponse = Schema.decodeUnknownSync(WebhooksResponse)

const text = (value: string, style?: string) => {
  const element = document.createElement('span')
  element.textContent = value
  if (style !== undefined) element.style.cssText = style
  return element
}

const dateText = (timestamp: number | null) =>
  timestamp === null
    ? 'never'
    : new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'short' }).format(
        timestamp * 1000,
      )

export const mount: Agent.UI.Mount = (root, ctx) => {
  const wrapper = document.createElement('div')
  wrapper.style.cssText =
    'height:100%;box-sizing:border-box;display:flex;flex-direction:column;background:var(--background);color:var(--foreground);font:14px ui-sans-serif,system-ui,sans-serif;'
  const header = document.createElement('div')
  header.style.cssText =
    'display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px 16px;border-bottom:1px solid var(--border);'
  const title = document.createElement('strong')
  title.textContent = 'Webhooks'
  const refresh = document.createElement('button')
  refresh.type = 'button'
  refresh.textContent = 'Refresh'
  refresh.style.cssText =
    'border:1px solid var(--border);border-radius:999px;background:var(--secondary);color:var(--foreground);padding:5px 10px;font:inherit;cursor:pointer;'
  header.append(title, refresh)
  const list = document.createElement('div')
  list.style.cssText = 'min-height:0;flex:1;overflow-y:auto;padding:8px 16px 16px;'
  wrapper.append(header, list)
  root.append(wrapper)

  let disposed = false
  const render = (entries: ReadonlyArray<WebhookEntry>) => {
    list.replaceChildren()
    if (entries.length === 0) {
      const empty = document.createElement('p')
      empty.style.cssText = 'margin:8px 0;color:var(--muted-foreground);'
      empty.textContent = 'No webhooks.'
      list.append(empty)
      return
    }
    for (const entry of entries) {
      const row = document.createElement('div')
      row.style.cssText = 'padding:10px 0;border-bottom:1px solid var(--border);'
      const top = document.createElement('div')
      top.style.cssText = 'display:flex;align-items:center;gap:8px;min-width:0;'
      const name = text(
        entry.name,
        'min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600;',
      )
      const state = text(
        entry.enabled ? 'enabled' : 'disabled',
        `margin-left:auto;flex:none;font-size:12px;color:${entry.enabled ? 'var(--ok)' : 'var(--muted-foreground)'};`,
      )
      top.append(name, state)
      const meta = text(
        `created ${dateText(entry.createdAt)} · triggered ${dateText(entry.lastTriggeredAt)}`,
        'display:block;margin-top:4px;font-size:12px;color:var(--muted-foreground);',
      )
      row.append(top, meta)
      list.append(row)
    }
  }

  const showError = (message: string) => {
    if (disposed) return
    list.replaceChildren()
    const error = document.createElement('p')
    error.style.cssText = 'margin:8px 0;color:var(--destructive);overflow-wrap:anywhere;'
    error.textContent = message
    list.append(error)
  }

  const load = async () => {
    try {
      const response = await ctx.fetch('hooks')
      if (!response.ok) throw new Error(`webhooks request failed with ${response.status}`)
      const body = decodeWebhooksResponse(await response.json())
      if (!disposed) render(body.webhooks)
    } catch (cause) {
      showError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  refresh.addEventListener('click', () => void load())
  void load()
  return () => {
    disposed = true
    wrapper.remove()
  }
}
