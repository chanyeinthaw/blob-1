// Runs first in the pages that Blob-1 keeps open. Chrome without a window takes every page for the one in front, and
// a messenger would mark what comes as read. So this is a tab in the background, except while the owner looks at
// it, which `view.blood` tells.
if (/^https?:$/.test(location.protocol)) {
  const isWatched = () => sessionStorage.getItem('blobWatched') === '1'
  document.hasFocus = isWatched
  Object.defineProperty(document, 'hidden', { get: () => !isWatched() })
  Object.defineProperty(document, 'visibilityState', {
    get: () => (isWatched() ? 'visible' : 'hidden'),
  })
  window.addEventListener('blob-watch', ({ detail }) => {
    sessionStorage.setItem('blobWatched', detail)
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event(isWatched() ? 'focus' : 'blur'))
  })
}
