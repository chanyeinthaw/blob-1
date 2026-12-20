import { Api } from '@blob-1/client/api'
import { Effect, Schema } from 'effect'
import { Command, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { Toaster } from 'effect/ui/kit'

import { BellIcon, BellOffIcon, SendIcon } from '~/components/icons'
import { Switch } from '~/components/ui/Switch'
import { buttonClass } from '~/components/ui/styles'
import {
  getActivePushSubscription,
  isDesktopNotificationsEnabled,
  isPushSupported,
  registerWebPush,
  setDesktopNotificationsPreference,
  unregisterWebPush,
} from '~/lib/notifications'
import { formatApiError, notifyError, notifySuccess } from '~/lib/runtime'

const PermissionSchema = Schema.Literals(['default', 'granted', 'denied', 'unsupported'])
type BrowserPermission = typeof PermissionSchema.Type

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

const NotifMessage = UiSchema.TaggedEnum({
  LoadedPush: {
    publicKey: Schema.NullOr(Schema.String),
    subscriptionCount: Schema.Finite,
    pushSubscribed: Schema.Boolean,
  },
  Toggled: { enable: Schema.Boolean },
  ToggleDone: {
    enabled: Schema.Boolean,
    permission: PermissionSchema,
    pushSubscribed: Schema.Boolean,
    subscriptionCount: Schema.Finite,
  },
  ClickedTest: {},
  TestDone: {},
})

export class LoadPushStatus extends Command.Service<LoadPushStatus>()('general/LoadPushStatus', {
  success: NotifMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return () =>
        Effect.gen(function* () {
          const [status, sub] = yield* Effect.all([
            api
              .request('push.status', {})
              .pipe(Effect.orElseSucceed(() => ({ publicKey: '', subscriptionCount: 0 }))),
            Effect.promise(() => getActivePushSubscription().catch(() => null)),
          ])
          return NotifMessage.LoadedPush({
            publicKey: status.publicKey.length > 0 ? status.publicKey : null,
            subscriptionCount: status.subscriptionCount,
            pushSubscribed: sub !== null,
          })
        })
    }),
  )
}

export class ToggleDesktopNotifications extends Command.Service<ToggleDesktopNotifications>()(
  'general/ToggleDesktopNotifications',
  {
    args: { enable: Schema.Boolean, publicKey: Schema.NullOr(Schema.String) },
    success: NotifMessage,
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      const toaster = yield* Toaster
      return ({ enable, publicKey }) =>
        Effect.gen(function* () {
          if (enable) {
            if (!('Notification' in globalThis)) {
              return NotifMessage.ToggleDone({
                enabled: false,
                permission: 'unsupported',
                pushSubscribed: false,
                subscriptionCount: 0,
              })
            }
            const perm: BrowserPermission =
              Notification.permission === 'granted'
                ? 'granted'
                : yield* Effect.promise(() => Notification.requestPermission())
            if (perm !== 'granted') {
              setDesktopNotificationsPreference(false)
              return NotifMessage.ToggleDone({
                enabled: false,
                permission: perm,
                pushSubscribed: false,
                subscriptionCount: 0,
              })
            }
            setDesktopNotificationsPreference(true)
            let pushSubscribed = false
            let subscriptionCount = 0
            if (isPushSupported() && publicKey) {
              const registered = yield* Effect.tryPromise({
                try: () => registerWebPush(publicKey),
                catch: () => null,
              }).pipe(
                Effect.flatMap(sub => api.request('push.subscribe', sub).pipe(Effect.as(true))),
                Effect.orElseSucceed(() => false),
              )
              pushSubscribed = registered
              if (registered) {
                const refreshed = yield* api
                  .request('push.status', {})
                  .pipe(Effect.orElseSucceed(() => ({ publicKey: '', subscriptionCount: 0 })))
                subscriptionCount = refreshed.subscriptionCount
              }
            }
            yield* notifySuccess(toaster, 'Notifications enabled')
            return NotifMessage.ToggleDone({
              enabled: true,
              permission: perm,
              pushSubscribed,
              subscriptionCount,
            })
          }

          setDesktopNotificationsPreference(false)
          const endpoint = yield* Effect.promise(() => unregisterWebPush().catch(() => null))
          if (endpoint) {
            yield* api.request('push.unsubscribe', { endpoint }).pipe(Effect.ignore)
          }
          const refreshed = yield* api
            .request('push.status', {})
            .pipe(Effect.orElseSucceed(() => ({ publicKey: '', subscriptionCount: 0 })))
          return NotifMessage.ToggleDone({
            enabled: false,
            permission: readPermission(),
            pushSubscribed: false,
            subscriptionCount: refreshed.subscriptionCount,
          })
        })
    }),
  )
}

export class SendTestPush extends Command.Service<SendTestPush>()('general/SendTestPush', {
  args: { pushSubscribed: Schema.Boolean },
  success: NotifMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      const toaster = yield* Toaster
      return ({ pushSubscribed }) =>
        Effect.gen(function* () {
          if (pushSubscribed) {
            const res = yield* api.request('push.test', {})
            yield* notifySuccess(
              toaster,
              res.sent > 0 ? 'Test push sent' : 'No active push devices reached',
            )
          } else if ('Notification' in globalThis && Notification.permission === 'granted') {
            yield* Effect.sync(() => {
              const notification = new Notification('Blob-1', {
                body: 'Browser notifications are working.',
                icon: '/pwa-192.png',
                tag: 'blob-1-test',
              })
              notification.addEventListener('click', () => {
                window.focus()
                notification.close()
              })
            })
          }
          return NotifMessage.TestDone()
        }).pipe(
          Effect.catch(err =>
            notifyError(toaster, formatApiError(err)).pipe(Effect.as(NotifMessage.TestDone())),
          ),
        )
    }),
  )
}

export const NotificationsRow = Html.component({
  name: 'NotificationsRow',
  model: Schema.Struct({
    permission: PermissionSchema,
    enabled: Schema.Boolean,
    publicKey: Schema.NullOr(Schema.String),
    pushSubscribed: Schema.Boolean,
    subscriptionCount: Schema.Finite,
    busy: Schema.Boolean,
  }),
  message: NotifMessage,
}).make({
  init: $ =>
    $.set({
      permission: readPermission(),
      enabled: isDesktopNotificationsEnabled(),
      publicKey: null,
      pushSubscribed: false,
      subscriptionCount: 0,
      busy: false,
    }).run(LoadPushStatus.make()),
  update: {
    LoadedPush: ($, { publicKey, subscriptionCount, pushSubscribed }) =>
      $.evolve({ publicKey, subscriptionCount, pushSubscribed }),
    Toggled: ($, { enable }) =>
      $.evolve({ busy: true }).run(
        ToggleDesktopNotifications.make({ enable, publicKey: $.model.publicKey }),
      ),
    ToggleDone: ($, { enabled, permission, pushSubscribed, subscriptionCount }) =>
      $.evolve({ busy: false, enabled, permission, pushSubscribed, subscriptionCount }),
    ClickedTest: $ =>
      $.evolve({ busy: true }).run(SendTestPush.make({ pushSubscribed: $.model.pushSubscribed })),
    TestDone: $ => $.evolve({ busy: false }),
  },
  view: (h, model) =>
    h.div.class('flex items-center justify-between gap-4 px-4 py-3').children(
      h.div
        .class('flex min-w-0 items-center gap-3')
        .children(
          h.div
            .class(
              'grid size-8 shrink-0 place-items-center rounded-lg bg-secondary text-muted-foreground',
            )
            .children(
              model.enabled
                ? BellIcon(h, { className: 'size-4 text-foreground' })
                : BellOffIcon(h, { className: 'size-4' }),
            ),
          h.div
            .class('min-w-0')
            .children(
              h.p.class('text-[13px] font-medium text-foreground').children('Notifications'),
              h.p
                .class('text-xs text-muted-foreground')
                .children(
                  statusSummary(
                    model.permission,
                    model.enabled,
                    model.pushSubscribed,
                    model.subscriptionCount,
                  ),
                ),
            ),
        ),
      h.div.class('flex shrink-0 items-center gap-2').children(
        model.enabled && model.permission === 'granted'
          ? h.button
              .attrs({ type: 'button' })
              .disabled(model.busy)
              .class(
                buttonClass({
                  variant: 'ghost',
                  size: 'xs',
                  className: 'gap-1.5 text-muted-foreground',
                }),
              )
              .on('click', NotifMessage.ClickedTest())
              .children(SendIcon(h, { className: 'size-3' }), 'Test')
          : null,
        Switch(h, {
          key: 'notifications-switch',
          props: {
            ariaLabel: 'Enable notifications',
            checked: model.enabled && model.permission === 'granted',
            disabled:
              model.busy || model.permission === 'unsupported' || model.permission === 'denied',
          },
          onEmit: {
            CheckedChanged: ({ checked }) => NotifMessage.Toggled({ enable: checked }),
          },
        }),
      ),
    ),
})
