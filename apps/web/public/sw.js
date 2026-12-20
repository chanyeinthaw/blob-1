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
  const targetPath = new URL(payload.url, self.location.origin).pathname

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(clientList => {
      const viewingSameRoute = clientList.some(client => {
        if (!client.focused && client.visibilityState !== 'visible') return false
        return new URL(client.url).pathname === targetPath
      })
      if (viewingSameRoute) return
      return self.registration.showNotification(payload.title, {
        body: payload.body,
        icon: '/pwa-192.png',
        badge: '/pwa-192.png',
        tag: payload.tag,
        data: { url: payload.url },
      })
    }),
  )
})

self.addEventListener('notificationclick', event => {
  event.notification.close()
  const targetUrl = String(event.notification.data?.url || '/')
  const resolved = new URL(targetUrl, self.location.origin).href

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
