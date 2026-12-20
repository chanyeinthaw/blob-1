import { Api } from '@blob-1/client/api'
import { getDesktopBridge } from '@blob-1/client/serverUrl'
import { PushInactiveTimeout } from '@blob-1/contracts'
import { Effect, Schema } from 'effect'
import { Command, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { BellIcon, BellOffIcon, ClockIcon, SendIcon } from '~/components/icons'
import { Select } from '~/components/ui/Select'
import { Switch } from '~/components/ui/Switch'
import { buttonClass } from '~/components/ui/styles'
import {
  getActivePushSubscription,
  isDesktopNotificationsEnabled,
  isPushSupported,
  registerWebPush,
  setDesktopNotificationsPreference,
  showLocalNotification,
  unregisterWebPush,
} from '~/lib/notifications'
import { changeSubscription, formatApiError } from '~/lib/runtime'

const DEFAULT_INACTIVE_TIMEOUT: PushInactiveTimeout = 60
const isPushInactiveTimeout = Schema.is(PushInactiveTimeout)

const INACTIVE_TIMEOUT_OPTIONS = [
  { value: '60', label: '1 minute' },
  { value: '120', label: '2 minutes' },
  { value: '300', label: '5 minutes' },
  { value: '600', label: '10 minutes' },
] as const

class PushClientError extends Schema.TaggedError<
  PushClientError,
  { readonly brand: unique symbol }
>()('PushClientError', {
  message: Schema.String,
}) {}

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
  RefreshRequested: {},
  LoadedPush: {
    publicKey: Schema.NullOr(Schema.String),
    subscriptionCount: Schema.Finite,
    pushSubscribed: Schema.Boolean,
    inactiveTimeoutSeconds: PushInactiveTimeout,
  },
  Toggled: { enable: Schema.Boolean },
  ToggleDone: {
    enabled: Schema.Boolean,
    permission: PermissionSchema,
    pushSubscribed: Schema.Boolean,
    subscriptionCount: Schema.Finite,
    error: Schema.NullOr(Schema.String),
  },
  ClickedTest: {},
  TestDone: {
    publicKey: Schema.optional(Schema.NullOr(Schema.String)),
    pushSubscribed: Schema.optional(Schema.Boolean),
    subscriptionCount: Schema.optional(Schema.Finite),
    error: Schema.NullOr(Schema.String),
  },
  ChangedInactiveTimeout: { seconds: PushInactiveTimeout },
  InactiveTimeoutSaved: {
    seconds: Schema.NullOr(PushInactiveTimeout),
    error: Schema.NullOr(Schema.String),
  },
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
            api.request('push.status', {}).pipe(
              Effect.orElseSucceed(() => ({
                publicKey: '',
                subscriptionCount: 0,
                inactiveTimeoutSeconds: DEFAULT_INACTIVE_TIMEOUT,
              })),
            ),
            getDesktopBridge() !== null
              ? Effect.succeed(null)
              : Effect.promise(() => getActivePushSubscription().catch(() => null)),
          ])
          return NotifMessage.LoadedPush({
            publicKey: status.publicKey.length > 0 ? status.publicKey : null,
            subscriptionCount: status.subscriptionCount,
            pushSubscribed: sub !== null,
            inactiveTimeoutSeconds: status.inactiveTimeoutSeconds,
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
      return ({ enable, publicKey }) =>
        Effect.gen(function* () {
          if (enable) {
            if (!('Notification' in globalThis)) {
              return NotifMessage.ToggleDone({
                enabled: false,
                permission: 'unsupported',
                pushSubscribed: false,
                subscriptionCount: 0,
                error: null,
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
                error: null,
              })
            }
            setDesktopNotificationsPreference(true)
            let pushSubscribed = false
            let subscriptionCount = 0
            let pushError: string | null = null
            const vapidKey =
              publicKey ??
              (yield* api.request('push.status', {}).pipe(
                Effect.map(s => (s.publicKey.length > 0 ? s.publicKey : null)),
                Effect.orElseSucceed(() => null),
              ))
            if (isPushSupported() && vapidKey) {
              const registered = yield* Effect.tryPromise({
                try: () => registerWebPush(vapidKey),
                catch: err =>
                  new PushClientError({
                    message:
                      err instanceof Error
                        ? err.message
                        : 'Failed to register Web Push subscription',
                  }),
              }).pipe(
                Effect.flatMap(sub => api.request('push.subscribe', sub).pipe(Effect.as(true))),
                Effect.catch(err => {
                  pushError = formatApiError(err)
                  return Effect.succeed(false)
                }),
              )
              pushSubscribed = registered
              if (registered) {
                const refreshed = yield* api.request('push.status', {}).pipe(
                  Effect.orElseSucceed(() => ({
                    publicKey: '',
                    subscriptionCount: 0,
                    inactiveTimeoutSeconds: DEFAULT_INACTIVE_TIMEOUT,
                  })),
                )
                subscriptionCount = refreshed.subscriptionCount
              }
            }
            return NotifMessage.ToggleDone({
              enabled: true,
              permission: perm,
              pushSubscribed,
              subscriptionCount,
              error: pushError,
            })
          }

          setDesktopNotificationsPreference(false)
          const endpoint = yield* Effect.promise(() => unregisterWebPush().catch(() => null))
          if (endpoint) {
            yield* api.request('push.unsubscribe', { endpoint }).pipe(Effect.ignore)
          }
          const refreshed = yield* api.request('push.status', {}).pipe(
            Effect.orElseSucceed(() => ({
              publicKey: '',
              subscriptionCount: 0,
              inactiveTimeoutSeconds: DEFAULT_INACTIVE_TIMEOUT,
            })),
          )
          return NotifMessage.ToggleDone({
            enabled: false,
            permission: readPermission(),
            pushSubscribed: false,
            subscriptionCount: refreshed.subscriptionCount,
            error: null,
          })
        })
    }),
  )
}

export class SendTestPush extends Command.Service<SendTestPush>()('general/SendTestPush', {
  args: { publicKey: Schema.NullOr(Schema.String) },
  success: NotifMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return ({ publicKey }) =>
        Effect.gen(function* () {
          if (!('Notification' in globalThis) || Notification.permission !== 'granted') {
            return NotifMessage.TestDone({ error: 'Notifications permission is not granted.' })
          }

          if (isPushSupported()) {
            const status = yield* api.request('push.status', {}).pipe(
              Effect.orElseSucceed(() => ({
                publicKey: publicKey ?? '',
                subscriptionCount: 0,
                inactiveTimeoutSeconds: DEFAULT_INACTIVE_TIMEOUT,
              })),
            )
            const vapidKey = status.publicKey.length > 0 ? status.publicKey : publicKey
            if (vapidKey) {
              const registered = yield* Effect.tryPromise({
                try: () => registerWebPush(vapidKey),
                catch: err =>
                  new PushClientError({
                    message:
                      err instanceof Error
                        ? err.message
                        : 'Failed to register Web Push subscription',
                  }),
              })
              yield* api.request('push.subscribe', registered)
              const res = yield* api.request('push.test', {})
              const refreshed = yield* api
                .request('push.status', {})
                .pipe(Effect.orElseSucceed(() => status))
              return NotifMessage.TestDone({
                publicKey: vapidKey,
                pushSubscribed: true,
                subscriptionCount: refreshed.subscriptionCount,
                error: res.sent > 0 ? null : 'No active push devices reached.',
              })
            }
          }

          yield* Effect.tryPromise({
            try: () =>
              showLocalNotification('Blob-1', 'Browser notifications are working.', {
                tag: 'blob-1-test',
              }),
            catch: err =>
              new PushClientError({
                message: err instanceof Error ? err.message : 'Failed to show browser notification',
              }),
          })
          return NotifMessage.TestDone({ error: null })
        }).pipe(
          Effect.catch(err =>
            Effect.succeed(NotifMessage.TestDone({ error: formatApiError(err) })),
          ),
        )
    }),
  )
}

export class SetPushInactiveTimeout extends Command.Service<SetPushInactiveTimeout>()(
  'general/SetPushInactiveTimeout',
  {
    args: { seconds: PushInactiveTimeout },
    success: NotifMessage,
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return ({ seconds }) =>
        api.request('push.setInactiveTimeout', { seconds }).pipe(
          Effect.match({
            onSuccess: () => NotifMessage.InactiveTimeoutSaved({ seconds, error: null }),
            onFailure: err =>
              NotifMessage.InactiveTimeoutSaved({ seconds: null, error: formatApiError(err) }),
          }),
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
    inactiveTimeoutSeconds: PushInactiveTimeout,
    busy: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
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
      inactiveTimeoutSeconds: DEFAULT_INACTIVE_TIMEOUT,
      busy: false,
      error: null,
    }).run(LoadPushStatus.make()),
  subscriptions: () => [changeSubscription('push', NotifMessage.RefreshRequested())],
  update: {
    RefreshRequested: $ => $.run(LoadPushStatus.make()),
    LoadedPush: ($, { publicKey, subscriptionCount, pushSubscribed, inactiveTimeoutSeconds }) =>
      $.evolve({ publicKey, subscriptionCount, pushSubscribed, inactiveTimeoutSeconds }),
    Toggled: ($, { enable }) =>
      $.evolve({ busy: true, error: null }).run(
        ToggleDesktopNotifications.make({ enable, publicKey: $.model.publicKey }),
      ),
    ToggleDone: ($, { enabled, permission, pushSubscribed, subscriptionCount, error }) =>
      $.evolve({ busy: false, enabled, permission, pushSubscribed, subscriptionCount, error }),
    ClickedTest: $ =>
      $.evolve({ busy: true, error: null }).run(
        SendTestPush.make({ publicKey: $.model.publicKey }),
      ),
    TestDone: ($, { publicKey, pushSubscribed, subscriptionCount, error }) =>
      $.evolve({
        busy: false,
        publicKey: publicKey !== undefined ? publicKey : $.model.publicKey,
        pushSubscribed: pushSubscribed ?? $.model.pushSubscribed,
        subscriptionCount: subscriptionCount ?? $.model.subscriptionCount,
        error,
      }),
    ChangedInactiveTimeout: ($, { seconds }) =>
      $.evolve({ busy: true, error: null, inactiveTimeoutSeconds: seconds }).run(
        SetPushInactiveTimeout.make({ seconds }),
      ),
    InactiveTimeoutSaved: ($, { seconds, error }) =>
      $.evolve({
        busy: false,
        inactiveTimeoutSeconds: seconds ?? $.model.inactiveTimeoutSeconds,
        error,
      }),
  },
  view: (h, model) => {
    const isDesktop = getDesktopBridge() !== null
    return h.div.class('divide-y divide-border').children(
      isDesktop
        ? null
        : h.div.class('flex items-center justify-between gap-4 px-4 py-3').children(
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
                      .class(
                        model.error ? 'text-xs text-destructive' : 'text-xs text-muted-foreground',
                      )
                      .children(
                        model.error ??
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
                    model.busy ||
                    model.permission === 'unsupported' ||
                    model.permission === 'denied',
                },
                onEmit: {
                  CheckedChanged: ({ checked }) => NotifMessage.Toggled({ enable: checked }),
                },
              }),
            ),
          ),
      h.div
        .class('flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between')
        .children(
          h.div
            .class('flex min-w-0 items-center gap-3')
            .children(
              h.div
                .class(
                  'grid size-8 shrink-0 place-items-center rounded-lg bg-secondary text-muted-foreground',
                )
                .children(ClockIcon(h, { className: 'size-4' })),
              h.div
                .class('min-w-0')
                .children(
                  h.p
                    .attrs({ id: 'general-push-timeout-label' })
                    .class('text-[13px] font-medium text-foreground')
                    .children('Push inactive timeout'),
                ),
            ),
          h.div.class('w-full sm:w-40').children(
            Select(h, {
              key: 'general-push-timeout',
              props: {
                value: String(model.inactiveTimeoutSeconds),
                items: INACTIVE_TIMEOUT_OPTIONS,
                ariaLabelledby: 'general-push-timeout-label',
                disabled: model.busy,
                size: 'sm',
                triggerClassName: 'h-10 text-[14px] md:h-8 md:text-xs',
              },
              onEmit: {
                Changed: ({ value }) => {
                  const parsed = Number(value)
                  return isPushInactiveTimeout(parsed)
                    ? NotifMessage.ChangedInactiveTimeout({ seconds: parsed })
                    : NotifMessage.RefreshRequested()
                },
              },
            }),
          ),
        ),
    )
  },
})
