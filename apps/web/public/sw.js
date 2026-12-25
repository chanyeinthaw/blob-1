self.addEventListener('install', () => {
  self.skipWaiting()
})

self.addEventListener('activate', event => {
  event.waitUntil(self.clients.claim())
})

function parsePushData(data) {
  try {
    const parsed = data.json()
    return {
      title: String(parsed?.title || 'Blob-1'),
      body: String(parsed?.body || 'New message'),
      url: String(parsed?.url || '/'),
      tag: String(parsed?.tag || 'blob-1'),
    }
  } catch {
    return {
      title: 'Blob-1',
      body: data.text() || 'New message',
      url: '/',
      tag: 'blob-1',
    }
  }
}

self.addEventListener('push', event => {
  if (!event.data) return
  const payload = parsePushData(event.data)

  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      icon: '/pwa-192.png',
      badge: '/pwa-192.png',
      tag: payload.tag,
      data: { url: payload.url },
    }),
  )
})

self.addEventListener('notificationclick', event => {
  event.notification.close()
  const targetUrl = String(event.notification.data?.url || '/')
  // `alert` tells the page that it was opened by a tap: see `src/lib/iphoneApp.ts`.
  const target = new URL(targetUrl, self.location.origin)
  target.searchParams.set('alert', event.notification.tag)
  const resolved = target.href

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async clientList => {
      const existing = clientList.find(client => 'focus' in client)
      if (existing) {
        await existing.focus()
        if ('navigate' in existing && existing.url !== resolved) {
          await existing.navigate(resolved)
        }
        return
      }
      if (self.clients.openWindow) {
        await self.clients.openWindow(resolved)
      }
    }),
  )
})
