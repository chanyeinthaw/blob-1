import { useAtomRefresh, useAtomSet, useAtomValue } from '@effect/atom-react'
import { Bell, BellOff, Send } from 'lucide-react'
import { AsyncResult } from 'effect/reactivity'
import { useEffect, useState } from 'react'

import { Section } from '~/components/layout/Page'
import { Button } from '~/components/ui/button'
import { Switch } from '~/components/ui/switch'
import {
  getActivePushSubscription,
  isDesktopNotificationsEnabled,
  isPushSupported,
  notifyMessageAtom,
  pushStatusAtom,
  pushSubscribeAtom,
  pushTestAtom,
  pushUnsubscribeAtom,
  registerWebPush,
  setDesktopNotificationsPreference,
  unregisterWebPush,
} from '~/lib/notifications'

type BrowserPermission = NotificationPermission | 'unsupported'

function readPermission(): BrowserPermission {
  if (!('Notification' in globalThis)) return 'unsupported'
  return Notification.permission
}

function statusSummary(
  permission: BrowserPermission,
  enabled: boolean,
  pushSubscribed: boolean,
  deviceCount: number,
): string {
  if (permission === 'unsupported') return 'This browser does not support notifications.'
  if (permission === 'denied') return 'Blocked in browser site settings.'
  if (!enabled) return 'Off for this browser.'
  if (pushSubscribed) {
    const suffix = deviceCount > 1 ? ` (${deviceCount} devices registered)` : ''
    return `Browser & background Web Push active${suffix}.`
  }
  return 'Browser notifications active while a tab is open.'
}

export function NotificationsSection() {
  const statusResult = useAtomValue(pushStatusAtom)
  const refreshStatus = useAtomRefresh(pushStatusAtom)
  const subscribePush = useAtomSet(pushSubscribeAtom, { mode: 'promise' })
  const unsubscribePush = useAtomSet(pushUnsubscribeAtom, { mode: 'promise' })
  const testPush = useAtomSet(pushTestAtom, { mode: 'promise' })
  const toast = useAtomSet(notifyMessageAtom)
  const [permission, setPermission] = useState<BrowserPermission>(readPermission)
  const [enabled, setEnabled] = useState<boolean>(isDesktopNotificationsEnabled)
  const [pushSubscribed, setPushSubscribed] = useState(false)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let active = true
    void getActivePushSubscription()
      .then(sub => {
        if (active) setPushSubscribed(sub !== null)
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [])

  const status = AsyncResult.isSuccess(statusResult) ? statusResult.value : null

  const enableNotifications = async () => {
    if (!('Notification' in globalThis)) return
    setBusy(true)
    try {
      const result =
        Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission()
      setPermission(result)
      if (result !== 'granted') {
        setDesktopNotificationsPreference(false)
        setEnabled(false)
        return
      }
      setDesktopNotificationsPreference(true)
      setEnabled(true)

      if (isPushSupported() && status?.publicKey) {
        try {
          const sub = await registerWebPush(status.publicKey)
          await subscribePush(sub)
          setPushSubscribed(true)
          refreshStatus()
        } catch {
          setPushSubscribed(false)
        }
      }
      toast({ kind: 'success', message: 'Notifications enabled' })
    } catch (error) {
      toast({
        kind: 'error',
        message: error instanceof Error ? error.message : 'Failed to enable notifications',
      })
    } finally {
      setBusy(false)
    }
  }

  const disableNotifications = async () => {
    setBusy(true)
    try {
      setDesktopNotificationsPreference(false)
      setEnabled(false)
      const endpoint = await unregisterWebPush().catch(() => null)
      if (endpoint) {
        await unsubscribePush({ endpoint })
        refreshStatus()
      }
      setPushSubscribed(false)
    } catch (error) {
      toast({
        kind: 'error',
        message: error instanceof Error ? error.message : 'Failed to disable notifications',
      })
    } finally {
      setBusy(false)
    }
  }

  const sendTest = async () => {
    setBusy(true)
    try {
      if (pushSubscribed) {
        const res = await testPush()
        toast({
          kind: 'success',
          message: res.sent > 0 ? 'Test push sent' : 'No active push devices reached',
        })
      } else if (permission === 'granted') {
        const notification = new Notification('Blob-1', {
          body: 'Browser notifications are working.',
          icon: '/pwa-192.png',
          tag: 'blob-1-test',
        })
        notification.addEventListener('click', () => {
          window.focus()
          notification.close()
        })
      }
    } catch (error) {
      toast({
        kind: 'error',
        message: error instanceof Error ? error.message : 'Failed to send test notification',
      })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Section
      title="Notifications"
      action={
        enabled && permission === 'granted' ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={busy}
            onClick={() => void sendTest()}
            className="gap-1.5 text-muted-foreground"
          >
            <Send className="size-3" />
            Test
          </Button>
        ) : null
      }
    >
      <div className="flex items-center justify-between gap-4 rounded-xl border border-border/70 bg-card px-4 py-3">
        <div className="flex min-w-0 items-center gap-3">
          <div className="grid size-8 shrink-0 place-items-center rounded-lg bg-secondary text-muted-foreground">
            {enabled ? <Bell className="size-4 text-foreground" /> : <BellOff className="size-4" />}
          </div>
          <div className="min-w-0">
            <p className="text-[13px] font-medium text-foreground">
              Chat, thread &amp; Inbox alerts
            </p>
            <p className="text-xs text-muted-foreground">
              {statusSummary(permission, enabled, pushSubscribed, status?.subscriptionCount ?? 0)}
            </p>
          </div>
        </div>
        <Switch
          aria-label="Enable notifications"
          checked={enabled && permission === 'granted'}
          disabled={busy || permission === 'unsupported' || permission === 'denied'}
          onCheckedChange={checked => {
            if (checked) void enableNotifications()
            else void disableNotifications()
          }}
        />
      </div>
    </Section>
  )
}
