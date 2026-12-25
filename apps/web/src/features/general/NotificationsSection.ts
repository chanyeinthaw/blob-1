import { Api } from '@blob-1/client/api'
import { getDesktopBridge } from '@blob-1/client/serverUrl'
import { PushInactiveTimeout } from '@blob-1/contracts'
import { Effect, Schema } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { Command, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { BellIcon, BellOffIcon, ClockIcon, ExternalLinkIcon, SendIcon } from '~/components/icons'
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
import { isIphone, opensAlertsInIphoneApp, setOpensAlertsInIphoneApp } from '~/lib/iphoneApp'
import { InvalidateQueries, PushStatusQuery } from '~/lib/queries'
import { formatApiError } from '~/lib/runtime'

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
  CheckedBrowserPush: { pushSubscribed: Schema.Boolean },
  Toggled: { enable: Schema.Boolean },
  ToggleDone: {
    enabled: Schema.Boolean,
    permission: PermissionSchema,
    pushSubscribed: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
  },
  ClickedTest: {},
  TestDone: {
    pushSubscribed: Schema.optional(Schema.Boolean),
    error: Schema.NullOr(Schema.String),
  },
  ChangedInactiveTimeout: { seconds: PushInactiveTimeout },
  InactiveTimeoutSaved: {
    error: Schema.NullOr(Schema.String),
  },
  ToggledIphoneApp: { enable: Schema.Boolean },
})

const CheckBrowserPushCommand = Command.make('general/CheckBrowserPush', {}, () =>
  getDesktopBridge() !== null
    ? Effect.succeed(NotifMessage.CheckedBrowserPush({ pushSubscribed: false }))
    : Effect.promise(() => getActivePushSubscription().catch(() => null)).pipe(
        Effect.map(sub => NotifMessage.CheckedBrowserPush({ pushSubscribed: sub !== null })),
      ),
)

export class ToggleDesktopNotifications extends Command.Service<ToggleDesktopNotifications>()(
  'general/ToggleDesktopNotifications',
  {
    args: { enable: Schema.Boolean, publicKey: Schema.NullOr(Schema.String) },
    success: NotifMessage,
    invalidates: () => [PushStatusQuery],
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
                error: null,
              })
            }
            setDesktopNotificationsPreference(true)
            let pushSubscribed = false
            let pushError: string | null = null
            const vapidKey =
              publicKey ??
              (yield* api.request('push.status', {}).pipe(
                Effect.map(s => (s.publicKey.length > 0 ? s.publicKey : null)),
                Effect.orElseSucceed(() => null),
              ))
            if (isPushSupported() && vapidKey) {
              pushSubscribed = yield* Effect.tryPromise({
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
            }
            return NotifMessage.ToggleDone({
              enabled: true,
              permission: perm,
              pushSubscribed,
              error: pushError,
            })
          }

          setDesktopNotificationsPreference(false)
          const endpoint = yield* Effect.promise(() => unregisterWebPush().catch(() => null))
          if (endpoint) {
            yield* api.request('push.unsubscribe', { endpoint }).pipe(Effect.ignore)
          }
          return NotifMessage.ToggleDone({
            enabled: false,
            permission: readPermission(),
            pushSubscribed: false,
            error: null,
          })
        })
    }),
  )
}

export class SendTestPush extends Command.Service<SendTestPush>()('general/SendTestPush', {
  args: { publicKey: Schema.NullOr(Schema.String) },
  success: NotifMessage,
  invalidates: () => [PushStatusQuery],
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
              return NotifMessage.TestDone({
                pushSubscribed: true,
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
    invalidates: () => [PushStatusQuery],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return ({ seconds }) =>
        api.request('push.setInactiveTimeout', { seconds }).pipe(
          Effect.match({
            onSuccess: () => NotifMessage.InactiveTimeoutSaved({ error: null }),
            onFailure: err => NotifMessage.InactiveTimeoutSaved({ error: formatApiError(err) }),
          }),
        )
    }),
  )
}

const SaveIphoneAppCommand = Command.make(
  'general/SaveIphoneApp',
  { args: { enable: Schema.Boolean } },
  ({ enable }) => Effect.sync(() => setOpensAlertsInIphoneApp(enable)),
)

export const NotificationsRow = Html.component({
  name: 'NotificationsRow',
  model: Schema.Struct({
    permission: PermissionSchema,
    enabled: Schema.Boolean,
    pushSubscribed: Schema.Boolean,
    pendingTimeout: Schema.NullOr(PushInactiveTimeout),
    busy: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
    iphoneApp: Schema.Boolean,
  }),
  message: NotifMessage,
  queries: {
    push: {
      query: PushStatusQuery,
      args: () => ({}),
    },
  },
}).make({
  init: $ =>
    $.set({
      permission: readPermission(),
      enabled: isDesktopNotificationsEnabled(),
      pushSubscribed: false,
      pendingTimeout: null,
      busy: false,
      error: null,
      iphoneApp: opensAlertsInIphoneApp(),
    }).run(CheckBrowserPushCommand.make()),
  update: {
    RefreshRequested: $ =>
      $.run(
        InvalidateQueries.make({ keys: ['push'] }).pipe(Command.asNoop),
        CheckBrowserPushCommand.make(),
      ),
    CheckedBrowserPush: ($, { pushSubscribed }) => $.evolve({ pushSubscribed }),
    Toggled: ($, { enable }) => {
      const publicKey = AsyncResult.isSuccess($.queries.push)
        ? $.queries.push.value.publicKey || null
        : null
      return $.evolve({ busy: true, error: null }).run(
        ToggleDesktopNotifications.make({ enable, publicKey }),
      )
    },
    ToggleDone: ($, { enabled, permission, pushSubscribed, error }) =>
      $.evolve({ busy: false, enabled, permission, pushSubscribed, error }),
    ClickedTest: $ => {
      const publicKey = AsyncResult.isSuccess($.queries.push)
        ? $.queries.push.value.publicKey || null
        : null
      return $.evolve({ busy: true, error: null }).run(SendTestPush.make({ publicKey }))
    },
    TestDone: ($, { pushSubscribed, error }) =>
      $.evolve({
        busy: false,
        pushSubscribed: pushSubscribed ?? $.model.pushSubscribed,
        error,
      }),
    ChangedInactiveTimeout: ($, { seconds }) =>
      $.evolve({ busy: true, error: null, pendingTimeout: seconds }).run(
        SetPushInactiveTimeout.make({ seconds }),
      ),
    InactiveTimeoutSaved: ($, { error }) => $.evolve({ busy: false, pendingTimeout: null, error }),
    ToggledIphoneApp: ($, { enable }) =>
      $.evolve({ iphoneApp: enable }).run(
        SaveIphoneAppCommand.make({ enable }).pipe(Command.asNoop),
      ),
  },
  view: (h, model) => {
    const isDesktop = getDesktopBridge() !== null
    const pushData = AsyncResult.isSuccess(h.queries.push) ? h.queries.push.value : null
    const subscriptionCount = pushData?.subscriptionCount ?? 0
    const inactiveTimeoutSeconds =
      model.pendingTimeout ?? pushData?.inactiveTimeoutSeconds ?? DEFAULT_INACTIVE_TIMEOUT

    return h.div.class('divide-y divide-border').children(
      isDesktop ? null : renderBrowserNotificationsRow(h, model, subscriptionCount),
      isIphone() ? renderIphoneAppRow(h, model.iphoneApp) : null,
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
                value: String(inactiveTimeoutSeconds),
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

function renderIphoneAppRow(h: Html.H<typeof NotifMessage.Type>, checked: boolean) {
  return h.div.class('flex items-center justify-between gap-4 px-4 py-3').children(
    h.div
      .class('flex min-w-0 items-center gap-3')
      .children(
        h.div
          .class(
            'grid size-8 shrink-0 place-items-center rounded-lg bg-secondary text-muted-foreground',
          )
          .children(ExternalLinkIcon(h, { className: 'size-4' })),
        h.p
          .class('text-[13px] font-medium text-foreground')
          .children('Open notifications in the iPhone app'),
      ),
    Switch(h, {
      key: 'iphone-app-switch',
      props: { ariaLabel: 'Open notifications in the iPhone app', checked },
      onEmit: {
        CheckedChanged: ({ checked: enable }) => NotifMessage.ToggledIphoneApp({ enable }),
      },
    }),
  )
}

function renderBrowserNotificationsRow(
  h: Html.H<typeof NotifMessage.Type>,
  model: {
    readonly enabled: boolean
    readonly permission: BrowserPermission
    readonly pushSubscribed: boolean
    readonly busy: boolean
    readonly error: string | null
  },
  subscriptionCount: number,
) {
  const active = model.enabled && model.permission === 'granted'
  return h.div.class('flex items-center justify-between gap-4 px-4 py-3').children(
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
              .class(model.error ? 'text-xs text-destructive' : 'text-xs text-muted-foreground')
              .children(
                model.error ??
                  statusSummary(
                    model.permission,
                    model.enabled,
                    model.pushSubscribed,
                    subscriptionCount,
                  ),
              ),
          ),
      ),
    h.div.class('flex shrink-0 items-center gap-2').children(
      active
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
          checked: active,
          disabled:
            model.busy || model.permission === 'unsupported' || model.permission === 'denied',
        },
        onEmit: {
          CheckedChanged: ({ checked }) => NotifMessage.Toggled({ enable: checked }),
        },
      }),
    ),
  )
}
