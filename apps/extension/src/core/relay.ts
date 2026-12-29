/** Carries what a page tells to the background. It runs beside the page, where the page cannot reach the extension. */
window.addEventListener('message', (event: MessageEvent<{ from?: string } | null>) => {
  if (event.source !== window || event.data?.from !== 'blob-1') return
  // After an update of the extension this page has the old one until it is loaded again.
  chrome.runtime.sendMessage(event.data).catch(() => undefined)
})
