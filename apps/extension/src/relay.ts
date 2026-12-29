// Only types, so that Slack's page does not load all of Effect.
import type { PageSaid, RETELL } from './wire.ts'

const retell: typeof RETELL = 'blob-retell'

/** Carries words between the page and the background. It runs beside the page, which cannot reach the extension. */
window.addEventListener('message', (event: MessageEvent<Partial<PageSaid> | null>) => {
  if (event.source !== window || event.data?.from !== 'blob-1') return
  // After an update of the extension this page has the old one until it is loaded again.
  chrome.runtime.sendMessage(event.data).catch(() => undefined)
})

chrome.runtime.onMessage.addListener(message => {
  if (message === retell) window.dispatchEvent(new Event(retell))
})
