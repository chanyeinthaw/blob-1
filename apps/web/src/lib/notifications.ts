import { request } from '@blob-1/client/api'
import type { NotificationPreview } from '@blob-1/contracts'
import { Effect } from 'effect'
import { Atom } from 'effect/reactivity'

import { Notify } from './notify'
import { AppRuntime } from './runtime'

export const unreadSummaryAtom = AppRuntime.atom(request('chat.unread', {})).pipe(Atom.keepAlive)

export const pushStatusAtom = AppRuntime.atom(request('push.status', {})).pipe(Atom.keepAlive)

export const markChatReadAtom = AppRuntime.fn(
  Effect.fnUntraced(function* (input: {
    readonly threadId: number | null
    readonly upToId: number
    readonly dismiss?: boolean
  }) {
    yield* request('chat.markRead', input).pipe(Effect.ignore)
  }),
)

export const pushSubscribeAtom = AppRuntime.fn(
  Effect.fn('Notifications.pushSubscribe')(function* (args: {
    readonly endpoint: string
    readonly p256dh: string
    readonly auth: string
    readonly userAgent?: string
  }) {
    return yield* request('push.subscribe', args)
  }),
)

export const pushUnsubscribeAtom = AppRuntime.fn(
  Effect.fn('Notifications.pushUnsubscribe')(function* (args: { readonly endpoint: string }) {
    return yield* request('push.unsubscribe', args)
  }),
)

export const pushTestAtom = AppRuntime.fn(
  Effect.fn('Notifications.pushTest')(function* () {
    return yield* request('push.test', {})
  }),
)

export const notifyMessageAtom = AppRuntime.fn(
  Effect.fn('Notifications.toast')(function* (args: {
    readonly kind: 'success' | 'error'
    readonly message: string
  }) {
    const notify = yield* Notify
    yield* args.kind === 'error' ? notify.error(args.message) : notify.success(args.message)
  }),
)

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

/** Updates the browser tab title and favicon dot to reflect total unread messages and notifications. */
export function syncTabBadge(totalUnread: number) {
  document.title = totalUnread > 0 ? `(${totalUnread > 99 ? '99+' : totalUnread}) Blob-1` : 'Blob-1'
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

export async function getActivePushSubscription(): Promise<PushSubscription | null> {
  if (!isPushSupported()) return null
  const reg = await navigator.serviceWorker.getRegistration('/sw.js')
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
  const existing = await reg.pushManager.getSubscription()
  const sub =
    existing ??
    (await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey),
    }))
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

/** Shows a browser desktop notification when the tab is unfocused, deduplicated by message tag. */
export function showBrowserNotification(
  preview: NotificationPreview,
  onNavigate: (url: string) => void,
) {
  if (!isDesktopNotificationsEnabled()) return
  if (document.visibilityState === 'visible') return
  const notification = new Notification(preview.title, {
    body: preview.body,
    icon: '/pwa-192.png',
    tag: `blob-1-${preview.id}`,
  })
  notification.addEventListener('click', () => {
    window.focus()
    onNavigate(preview.url)
    notification.close()
  })
}
