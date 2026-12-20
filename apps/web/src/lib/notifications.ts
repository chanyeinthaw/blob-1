import { getDesktopBridge } from '@blob-1/client/serverUrl'
import type { NotificationPreview } from '@blob-1/contracts'

const BLOB_PATH =
  'M43.6,-58.9C55.7,-49.6,64,-35.5,68.6,-20.1C73.3,-4.7,74.2,12,67.9,25.3C61.6,38.6,48,48.6,33.2,56.4C18.4,64.2,2.3,69.8,-14.4,69.4C-31.1,68.9,-48.3,62.3,-58.6,49.8C-68.9,37.3,-72.2,18.6,-70.8,1.4C-69.4,-15.8,-63.3,-31.6,-52.6,-41.4C-41.9,-51.2,-26.6,-55,-11.9,-61.8C2.8,-68.6,31.5,-68.2,43.6,-58.9Z'

function makeFaviconUri(hasUnread: boolean): string {
  const dot = hasUnread
    ? "<circle cx='26' cy='6' r='5.5' fill='%23ef4444' stroke='%23ffffff' stroke-width='1.5'/>"
    : ''
  return `data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='8' fill='%2318181b'/%3E%3Csvg x='8' y='8' width='16' height='16' viewBox='-80 -80 160 160'%3E%3Cpath fill='%23fafafa' d='${BLOB_PATH}'/%3E%3C/svg%3E${dot}%3C/svg%3E`
}

const CLEAN_FAVICON = makeFaviconUri(false)
const BADGE_FAVICON = makeFaviconUri(true)

export function syncTabBadge(totalUnread: number) {
  document.title = totalUnread > 0 ? `(${totalUnread > 99 ? '99+' : totalUnread}) Blob-1` : 'Blob-1'
  void getDesktopBridge()?.setUnreadCount(totalUnread)
  const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]')
  if (!link) return
  const desired = totalUnread > 0 ? BADGE_FAVICON : CLEAN_FAVICON
  if (link.href !== desired) link.href = desired
}

const PREF_KEY = 'blob-1:browser-notifications'

export function isDesktopNotificationsEnabled(): boolean {
  if (!('Notification' in globalThis)) return false
  if (Notification.permission !== 'granted') return false
  return window.localStorage.getItem(PREF_KEY) !== 'off'
}

export function setDesktopNotificationsPreference(enabled: boolean) {
  window.localStorage.setItem(PREF_KEY, enabled ? 'on' : 'off')
}

export function isPushSupported(): boolean {
  if (getDesktopBridge() !== null) return false
  return 'serviceWorker' in navigator && 'PushManager' in globalThis && 'Notification' in globalThis
}

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4)
  const base64 = (base64String + padding).replaceAll('-', '+').replaceAll('_', '/')
  const raw = window.atob(base64)
  const buffer = new ArrayBuffer(raw.length)
  const output = new Uint8Array(buffer)
  for (let i = 0; i < raw.length; i += 1) {
    output[i] = raw.charCodeAt(i)
  }
  return output
}

function arrayBufferToBase64Url(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return window.btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
}

async function getServiceWorkerRegistration(): Promise<ServiceWorkerRegistration | null> {
  if (!('serviceWorker' in navigator)) return null
  return (
    (await navigator.serviceWorker.getRegistration('/')) ??
    (await navigator.serviceWorker.getRegistration()) ??
    null
  )
}

function sameApplicationServerKey(
  existing: ArrayBuffer | null,
  expected: Uint8Array<ArrayBuffer>,
): boolean {
  if (!existing || existing.byteLength !== expected.byteLength) return false
  const actual = new Uint8Array(existing)
  for (let i = 0; i < expected.byteLength; i += 1) {
    if (actual[i] !== expected[i]) return false
  }
  return true
}

export async function getActivePushSubscription(): Promise<PushSubscription | null> {
  if (!isPushSupported()) return null
  const reg = await getServiceWorkerRegistration()
  if (!reg) return null
  return await reg.pushManager.getSubscription()
}

export async function registerWebPush(publicKey: string): Promise<{
  readonly endpoint: string
  readonly p256dh: string
  readonly auth: string
}> {
  const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' })
  await navigator.serviceWorker.ready
  const expectedKey = urlBase64ToUint8Array(publicKey)
  let sub = await reg.pushManager.getSubscription()
  if (sub && !sameApplicationServerKey(sub.options.applicationServerKey, expectedKey)) {
    await sub.unsubscribe()
    sub = null
  }
  sub ??= await reg.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: expectedKey,
  })
  const p256dh = sub.getKey('p256dh')
  const auth = sub.getKey('auth')
  if (!p256dh || !auth) throw new Error('Browser push subscription did not include encryption keys')
  return {
    endpoint: sub.endpoint,
    p256dh: arrayBufferToBase64Url(p256dh),
    auth: arrayBufferToBase64Url(auth),
  }
}

export async function unregisterWebPush(): Promise<string | null> {
  const sub = await getActivePushSubscription()
  if (!sub) return null
  const endpoint = sub.endpoint
  await sub.unsubscribe()
  return endpoint
}

export async function showLocalNotification(
  title: string,
  body: string,
  options: { readonly tag: string; readonly url?: string; readonly onClick?: () => void },
): Promise<void> {
  const reg = await getServiceWorkerRegistration()
  if (reg) {
    await reg.showNotification(title, {
      body,
      icon: '/pwa-192.png',
      badge: '/pwa-192.png',
      tag: options.tag,
      data: { url: options.url ?? '/' },
    })
    return
  }
  const notification = new Notification(title, {
    body,
    icon: '/pwa-192.png',
    tag: options.tag,
  })
  notification.addEventListener('click', () => {
    window.focus()
    options.onClick?.()
    notification.close()
  })
}

export function showBrowserNotification(
  preview: NotificationPreview,
  onNavigate: (url: string) => void,
) {
  const desktop = getDesktopBridge()
  if (desktop) {
    if (document.hasFocus()) return
    void desktop
      .showNotification({
        title: preview.title,
        body: preview.body,
        url: preview.url,
        tag: `blob-1-${preview.id}`,
      })
      .catch(() => undefined)
    return
  }
  if (!isDesktopNotificationsEnabled()) return
  if (document.visibilityState === 'visible') return
  void showLocalNotification(preview.title, preview.body, {
    tag: `blob-1-${preview.id}`,
    url: preview.url,
    onClick: () => onNavigate(preview.url),
  }).catch(() => undefined)
}
