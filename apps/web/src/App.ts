import { Api } from '@blob-1/client/api'
import { Session } from '@blob-1/client/session'
import { UnreadSummary } from '@blob-1/contracts'
import { Effect, Schema } from 'effect'
import { Command, Router, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { ToastProvider, ToasterRelay, Tooltip } from 'effect/ui/kit'

import { BlobTile } from '~/components/BlobMark'
import {
  CalendarClockIcon,
  InboxIcon,
  MessageSquareIcon,
  SettingsIcon,
  XIcon,
} from '~/components/icons'
import { PageError, focusRingClassName } from '~/components/layout/Page'
import { AttachViewportShell, SignOutButton } from '~/components/layout/Shell'
import { tooltipPopupClass, topLayerResetClass } from '~/components/ui/styles'
import { InboxPage } from '~/features/inbox/InboxPage'
import { ModelsPage } from '~/features/models/ModelsPage'
import { SchedulesPage } from '~/features/schedules/SchedulesPage'
import { SignInScreen } from '~/features/session/SignInScreen'
import { SettingsLayout, type SettingsSection } from '~/features/settings/SettingsLayout'
import { WebChatPage } from '~/features/webchat/WebChatPage'
import {
  getActivePushSubscription,
  showBrowserNotification,
  syncTabBadge,
} from '~/lib/notifications'
import { changeSubscription, formatApiError, unauthorizedSubscription } from '~/lib/runtime'
import { clearSignedIn, isConfirmedSignedIn, markSignedIn } from '~/lib/session'
import { cn } from '~/lib/utils'
import {
  AppNavigation,
  AppRoute,
  isChatRoute,
  isInboxRoute,
  isSchedulesRoute,
  isSettingsRoute,
} from '~/routes'

const RailTipMessage = UiSchema.TaggedEnum({
  Opened: {},
  Closed: {},
})

const RailLink = Html.component({
  name: 'RailLink',
  props: Schema.Struct({
    href: Schema.String,
    label: Schema.String,
    kind: Schema.Literals(['logo', 'chat', 'inbox', 'schedules', 'settings']),
    active: Schema.Boolean,
    unread: Schema.Int,
  }),
  model: Schema.Struct({ open: Schema.Boolean }),
  message: RailTipMessage,
}).make({
  init: () => ({ open: false }),
  update: {
    Opened: () => ({ open: true }),
    Closed: () => ({ open: false }),
  },
  view: (h, model) => {
    const { href, label, kind, active, unread } = h.props
    const tipText = unread > 0 ? `${label} · ${unread}` : label
    const icon =
      kind === 'logo'
        ? BlobTile(h)
        : kind === 'chat'
          ? MessageSquareIcon(h, { className: 'size-3.5', strokeWidth: active ? 2 : 1.75 })
          : kind === 'inbox'
            ? InboxIcon(h, { className: 'size-3.5', strokeWidth: active ? 2 : 1.75 })
            : kind === 'schedules'
              ? CalendarClockIcon(h, { className: 'size-3.5', strokeWidth: active ? 2 : 1.75 })
              : SettingsIcon(h, { className: 'size-3.5', strokeWidth: active ? 2 : 1.75 })

    return Tooltip(h, {
      props: { open: model.open, delay: 300, side: 'right', sideOffset: 8 },
      onEmit: {
        RequestedOpen: () => RailTipMessage.Opened(),
        RequestedClose: () => RailTipMessage.Closed(),
      },
      view: tip =>
        h.span.class('inline-flex').children(
          tip
            .trigger(
              h.a.attrs({
                href,
                'aria-label': unread > 0 ? `${label} (${unread})` : label,
                'aria-current': active && kind !== 'logo' ? 'page' : undefined,
              }),
            )
            .class(
              cn(
                'relative grid size-8 place-items-center rounded-[8px] transition-colors',
                focusRingClassName,
                kind === 'logo'
                  ? 'hover:bg-accent'
                  : active
                    ? 'bg-nav-active text-foreground'
                    : 'text-muted-foreground hover:bg-accent hover:text-foreground',
              ),
            )
            .children(
              icon,
              unread > 0
                ? h.span
                    .attrs({ 'aria-hidden': 'true' })
                    .class(
                      'absolute top-0.5 right-0.5 flex min-w-3.5 items-center justify-center rounded-full bg-primary px-1 text-[9px] leading-[14px] font-semibold text-primary-foreground tabular-nums',
                    )
                    .children(unread > 99 ? '99+' : String(unread))
                : null,
            ),
          tip
            .positioner(h.div)
            .class(topLayerResetClass)
            .children(tip.popup(h.div).class(tooltipPopupClass).children(tipText)),
        ),
    })
  },
})

const AppMessage = UiSchema.TaggedEnum({
  RouteChanged: { route: AppRoute },
  SessionChecked: { authenticated: Schema.Boolean },
  Authenticated: {},
  BecameUnauthorized: {},
  ModelsLoaded: { hasMain: Schema.Boolean },
  ModelsFailed: { error: Schema.String },
  RefreshModels: {},
  FinishedSetup: {},
  UnreadLoaded: { summary: UnreadSummary },
  RefreshUnread: {},
})

export class CheckAppSession extends Command.Service<CheckAppSession>()('app/CheckSession', {
  success: AppMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const session = yield* Session
      return () =>
        session.state.pipe(
          Effect.match({
            onSuccess: state => {
              const authenticated = state === 'authenticated'
              if (authenticated) markSignedIn()
              else clearSignedIn()
              return AppMessage.SessionChecked({ authenticated })
            },
            onFailure: () => AppMessage.SessionChecked({ authenticated: isConfirmedSignedIn() }),
          }),
        )
    }),
  )
}

export class FetchMainModelStatus extends Command.Service<FetchMainModelStatus>()(
  'app/FetchMainModelStatus',
  { success: AppMessage },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return () =>
        api.request('models.get', {}).pipe(
          Effect.match({
            onSuccess: models => AppMessage.ModelsLoaded({ hasMain: models.main !== null }),
            onFailure: err => AppMessage.ModelsFailed({ error: formatApiError(err) }),
          }),
        )
    }),
  )
}

export class FetchUnreadSummary extends Command.Service<FetchUnreadSummary>()(
  'app/FetchUnreadSummary',
  { success: AppMessage },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return () =>
        api.request('chat.unread', {}).pipe(
          Effect.match({
            onSuccess: summary => AppMessage.UnreadLoaded({ summary }),
            onFailure: () =>
              AppMessage.UnreadLoaded({
                summary: { mainUnread: 0, inboxUnread: 0, latest: null },
              }),
          }),
        )
    }),
  )
}

const SyncTabBadgeCommand = Command.make(
  'app/SyncTabBadge',
  { args: { count: Schema.Int } },
  ({ count }) => Effect.sync(() => syncTabBadge(count)),
)

const MaybeNotifyBrowserCommand = Command.make(
  'app/MaybeNotifyBrowser',
  {
    args: {
      latest: Schema.Struct({
        id: Schema.Int,
        kind: Schema.Literals(['chat', 'thread', 'notify']),
        title: Schema.String,
        body: Schema.String,
        url: Schema.String,
      }),
    },
  },
  ({ latest }) =>
    Effect.promise(() => getActivePushSubscription()).pipe(
      Effect.andThen(sub => {
        if (sub !== null) return Effect.void
        return Effect.sync(() => {
          showBrowserNotification(latest, url => {
            window.history.pushState(null, '', url)
            window.dispatchEvent(new PopStateEvent('popstate'))
          })
        })
      }),
      Effect.ignore,
    ),
)

const SIMPLE_SETTINGS_SECTION = new Map<AppRoute['_tag'], SettingsSection>([
  ['Settings', 'index'],
  ['SettingsGeneral', 'general'],
  ['SettingsProviders', 'providers'],
  ['SettingsSkills', 'skills'],
  ['SettingsSecrets', 'secrets'],
  ['SettingsMcp', 'mcp'],
  ['SettingsBackups', 'backups'],
  ['SettingsExtensions', 'extensions'],
])

interface ResolvedSettingsProps {
  readonly section: SettingsSection
  readonly extensionId?: string
  readonly modelsEnabledFilter?: boolean
}

function settingsPropsFor(route: AppRoute): ResolvedSettingsProps | null {
  if (route._tag === 'SettingsModels') {
    if (route.search.enabled === 'true') {
      return { section: 'models', modelsEnabledFilter: true }
    }
    if (route.search.enabled === 'false') {
      return { section: 'models', modelsEnabledFilter: false }
    }
    return { section: 'models' }
  }
  if (route._tag === 'SettingsExt') {
    return { section: 'extensionApp', extensionId: route.params.id }
  }
  const section = SIMPLE_SETTINGS_SECTION.get(route._tag)
  return section !== undefined ? { section } : null
}

export const App = Html.component({
  name: 'App',
  props: Schema.Struct({
    route: AppRoute,
  }),
  model: Schema.Struct({
    route: AppRoute,
    authStatus: Schema.Literals(['checking', 'authenticated', 'unauthenticated']),
    modelsStatus: Schema.Literals(['idle', 'loading', 'ready', 'error']),
    modelsError: Schema.NullOr(Schema.String),
    needsSetup: Schema.Boolean,
    chatUnread: Schema.Int,
    inboxUnread: Schema.Int,
    lastSeenNotifId: Schema.NullOr(Schema.Int),
  }),
  message: AppMessage,
}).make({
  init: $ => {
    const signedIn = isConfirmedSignedIn()
    const base = $.set({
      route: $.props.route,
      authStatus: signedIn ? 'authenticated' : 'checking',
      modelsStatus: signedIn && $.props.route._tag !== 'Login' ? 'loading' : 'idle',
      modelsError: null,
      needsSetup: false,
      chatUnread: 0,
      inboxUnread: 0,
      lastSeenNotifId: null,
    })
    if (signedIn && $.props.route._tag !== 'Login') {
      return base.run(
        CheckAppSession.make(),
        FetchMainModelStatus.make(),
        FetchUnreadSummary.make(),
      )
    }
    return base.run(CheckAppSession.make())
  },
  subscriptions: $ => [
    Router.subscription(AppRoute, $.model.route, route => AppMessage.RouteChanged({ route })),
    $.model.authStatus === 'authenticated'
      ? unauthorizedSubscription(AppMessage.BecameUnauthorized())
      : false,
    $.model.authStatus === 'authenticated' && $.model.route._tag !== 'Login'
      ? changeSubscription('models', AppMessage.RefreshModels())
      : false,
    $.model.authStatus === 'authenticated' && $.model.route._tag !== 'Login'
      ? changeSubscription('chat', AppMessage.RefreshUnread())
      : false,
    $.model.authStatus === 'authenticated' && $.model.route._tag !== 'Login'
      ? changeSubscription('inbox', AppMessage.RefreshUnread())
      : false,
  ],
  update: {
    RouteChanged: ($, { route }) => {
      if (route._tag === 'NotFound') {
        return $.evolve({ route }).run(AppNavigation.Chat.replace().pipe(Command.asNoop))
      }
      if (route._tag === 'Login' && !isConfirmedSignedIn()) {
        return $.evolve({ route, authStatus: 'unauthenticated', modelsStatus: 'idle' })
      }
      if (route._tag !== 'Login' && $.model.authStatus === 'unauthenticated') {
        return $.evolve({ route }).run(AppNavigation.Login.replace().pipe(Command.asNoop))
      }
      if (
        route._tag !== 'Login' &&
        $.model.authStatus === 'authenticated' &&
        $.model.modelsStatus === 'idle'
      ) {
        return $.evolve({ route, modelsStatus: 'loading' }).run(
          FetchMainModelStatus.make(),
          FetchUnreadSummary.make(),
        )
      }
      return $.evolve({ route })
    },
    Authenticated: $ => {
      markSignedIn()
      const next = $.evolve({
        authStatus: 'authenticated',
        modelsStatus: 'loading',
        modelsError: null,
      })
      return $.model.route._tag === 'Login'
        ? next.run(
            AppNavigation.Chat.replace().pipe(Command.asNoop),
            FetchMainModelStatus.make(),
            FetchUnreadSummary.make(),
          )
        : next.run(FetchMainModelStatus.make(), FetchUnreadSummary.make())
    },
    BecameUnauthorized: $ => {
      clearSignedIn()
      const next = $.evolve({ authStatus: 'unauthenticated', modelsStatus: 'idle' })
      return $.model.route._tag === 'Login'
        ? next
        : next.run(AppNavigation.Login.replace().pipe(Command.asNoop))
    },
    SessionChecked: ($, { authenticated }) => {
      if (!authenticated) {
        const next = $.evolve({ authStatus: 'unauthenticated', modelsStatus: 'idle' })
        return $.model.route._tag === 'Login'
          ? next
          : next.run(AppNavigation.Login.replace().pipe(Command.asNoop))
      }
      if ($.model.route._tag === 'Login') {
        return $.evolve({ authStatus: 'authenticated', modelsStatus: 'loading' }).run(
          AppNavigation.Chat.replace().pipe(Command.asNoop),
          FetchMainModelStatus.make(),
          FetchUnreadSummary.make(),
        )
      }
      if ($.model.modelsStatus === 'idle') {
        return $.evolve({ authStatus: 'authenticated', modelsStatus: 'loading' }).run(
          FetchMainModelStatus.make(),
          FetchUnreadSummary.make(),
        )
      }
      return $.evolve({ authStatus: 'authenticated' })
    },
    ModelsLoaded: ($, { hasMain }) =>
      $.evolve({
        modelsStatus: 'ready',
        modelsError: null,
        needsSetup: $.model.modelsStatus === 'ready' ? $.model.needsSetup : !hasMain,
      }),
    ModelsFailed: ($, { error }) =>
      $.model.modelsStatus === 'ready'
        ? $.model
        : $.evolve({ modelsStatus: 'error', modelsError: error }),
    RefreshModels: $ => $.run(FetchMainModelStatus.make()),
    FinishedSetup: $ => $.evolve({ needsSetup: false }),
    RefreshUnread: $ => $.run(FetchUnreadSummary.make()),
    UnreadLoaded: ($, { summary }) => {
      const total = summary.mainUnread + summary.inboxUnread
      const latest = summary.latest
      const latestId = latest?.id ?? 0
      const prevSeen = $.model.lastSeenNotifId
      const shouldNotify = prevSeen !== null && latest !== null && latestId > prevSeen
      const next = $.evolve({
        chatUnread: summary.mainUnread,
        inboxUnread: summary.inboxUnread,
        lastSeenNotifId: prevSeen === null ? latestId : Math.max(prevSeen, latestId),
      })
      return shouldNotify && latest !== null
        ? next.run(
            SyncTabBadgeCommand.make({ count: total }).pipe(Command.asNoop),
            MaybeNotifyBrowserCommand.make({ latest }).pipe(Command.asNoop),
          )
        : next.run(SyncTabBadgeCommand.make({ count: total }).pipe(Command.asNoop))
    },
  },
  view: (h, model) =>
    ToastProvider(h, {
      props: { timeout: 4000, limit: 4 },
      view: toast =>
        h.div
          .class('app-shell flex')
          .onMount(AttachViewportShell())
          .children(
            ToasterRelay(h, {}),
            renderRootContent(h, model),
            toast
              .viewport(h.div)
              .class(
                'pointer-events-none fixed right-4 bottom-[calc(1rem+var(--mobile-nav-clearance))] z-50 flex w-full max-w-sm flex-col gap-2 md:bottom-4',
              )
              .children(
                toast.toasts.map(item =>
                  toast
                    .root({ element: h.div, toast: item })
                    .class(
                      cn(
                        'pointer-events-auto flex items-center justify-between gap-3 rounded-[10px] border bg-popover px-3.5 py-2.5 text-[13px] text-popover-foreground shadow-[var(--shadow-popover)]',
                        item.type === 'error' ? 'border-destructive/40' : 'border-border',
                      ),
                    )
                    .children(
                      h.div
                        .class('min-w-0 flex-1')
                        .children(
                          item.title
                            ? toast
                                .title({ element: h.p, toast: item })
                                .class('font-medium')
                                .children(item.title)
                            : null,
                          item.description
                            ? toast
                                .description({ element: h.p, toast: item })
                                .class('text-xs text-muted-foreground')
                                .children(item.description)
                            : null,
                        ),
                      toast
                        .close({
                          element: h.button.attrs({ type: 'button', 'aria-label': 'Dismiss' }),
                          toast: item,
                        })
                        .class(
                          'grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground',
                        )
                        .children(XIcon(h, { className: 'size-3.5' })),
                    ),
                ),
              ),
          ),
    }),
})

function renderRootContent(
  h: Html.H<typeof AppMessage.Type>,
  model: {
    readonly route: AppRoute
    readonly authStatus: 'checking' | 'authenticated' | 'unauthenticated'
    readonly modelsStatus: 'idle' | 'loading' | 'ready' | 'error'
    readonly modelsError: string | null
    readonly needsSetup: boolean
    readonly chatUnread: number
    readonly inboxUnread: number
  },
) {
  if (model.route._tag === 'Login' || model.authStatus === 'unauthenticated') {
    return SignInScreen(h, {
      key: 'signin',
      onEmit: { Authenticated: () => AppMessage.Authenticated() },
    })
  }

  if (
    model.authStatus === 'checking' ||
    model.modelsStatus === 'idle' ||
    model.modelsStatus === 'loading'
  ) {
    return h.div.class('m-auto text-muted-foreground').children('Connecting…')
  }

  if (model.modelsStatus === 'error') {
    return h.div
      .class('m-auto')
      .children(PageError(h, model.modelsError ?? 'Failed to connect', AppMessage.RefreshModels()))
  }

  if (model.needsSetup) {
    return h.main.class('relative size-full bg-shelf').children(
      h.div
        .class('absolute top-3 right-3')
        .children(SignOutButton(h, { key: 'setup-signout', props: {} })),
      h.div
        .class('pointer-events-none absolute inset-0 grid place-items-center px-3 py-6')
        .children(
          h.div
            .class(
              'pointer-events-auto flex max-h-[calc(100dvh-48px)] w-full max-w-[680px] flex-col gap-3',
            )
            .children(
              h.div
                .class('flex shrink-0 items-center gap-2')
                .children(
                  BlobTile(h, 'size-8 rounded-full'),
                  h.div
                    .class('float-bar rounded-2xl rounded-bl-sm px-4 py-3')
                    .children('Which models should I use?'),
                ),
              h.div
                .class(
                  'panel-card flex min-h-0 flex-col overflow-hidden rounded-[24px] bg-background',
                )
                .children(
                  ModelsPage(h, {
                    key: 'first-run-models',
                    props: { setupMode: true },
                    onEmit: { FinishedSetup: () => AppMessage.FinishedSetup() },
                  }),
                ),
            ),
        ),
    )
  }

  const route = model.route
  const showFloatingNav = !isSettingsRoute(route)

  return h.div
    .attrs({ 'data-mobile-nav': showFloatingNav ? 'visible' : 'hidden' })
    .class('flex min-h-0 min-w-0 flex-1 flex-col bg-background md:flex-row md:bg-shelf')
    .children(
      renderIconRail(h, route, model.chatUnread, model.inboxUnread),
      h.main
        .class('flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden')
        .children(renderRouteView(h, route)),
      showFloatingNav ? renderBottomNav(h, route, model.chatUnread, model.inboxUnread) : null,
    )
}

function parsePositiveInt(raw: string): number | undefined {
  const n = Number(raw)
  return Number.isInteger(n) && n > 0 ? n : undefined
}

function renderRouteView(h: Html.H<typeof AppMessage.Type>, route: AppRoute) {
  if (route._tag === 'Chat') {
    return WebChatPage(h, { key: 'webchat', props: {} })
  }
  if (route._tag === 'Thread') {
    const threadId = parsePositiveInt(route.params.threadId)
    return WebChatPage(h, {
      key: 'webchat',
      props: threadId !== undefined ? { threadId } : {},
    })
  }
  if (route._tag === 'Inbox') {
    return InboxPage(h, { key: 'inbox', props: {} })
  }
  if (route._tag === 'InboxItem') {
    const selectedId = parsePositiveInt(route.params.id)
    return InboxPage(h, {
      key: 'inbox',
      props: selectedId !== undefined ? { selectedId } : {},
    })
  }
  if (route._tag === 'Schedules') {
    return h.section
      .class(
        'linear-canvas @container/calendar flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden md:my-2 md:mr-2',
      )
      .children(SchedulesPage(h, { key: 'schedules' }))
  }
  const settings = settingsPropsFor(route)
  if (settings !== null) {
    return SettingsLayout(h, { key: 'settings', props: settings })
  }
  return WebChatPage(h, { key: 'webchat', props: {} })
}

function renderIconRail(
  h: Html.H<typeof AppMessage.Type>,
  route: AppRoute,
  chatUnread: number,
  inboxUnread: number,
) {
  const chatActive = isChatRoute(route)
  const inboxActive = isInboxRoute(route)
  const schedulesActive = isSchedulesRoute(route)
  const settingsActive = isSettingsRoute(route)

  return h.nav
    .attrs({ 'aria-label': 'Primary' })
    .class('hidden w-12 shrink-0 flex-col items-center bg-shelf pt-3.5 pb-2.5 md:flex')
    .children(
      RailLink(h, {
        key: 'rail-logo',
        props: {
          href: AppRoute.Chat.href(),
          label: 'Blob-1',
          kind: 'logo',
          active: false,
          unread: 0,
        },
      }),
      h.div.class('mt-3 flex flex-col items-center gap-1.5').children(
        RailLink(h, {
          key: 'rail-chat',
          props: {
            href: AppRoute.Chat.href(),
            label: 'Chat',
            kind: 'chat',
            active: chatActive,
            unread: chatUnread,
          },
        }),
        RailLink(h, {
          key: 'rail-inbox',
          props: {
            href: AppRoute.Inbox.href(),
            label: 'Inbox',
            kind: 'inbox',
            active: inboxActive,
            unread: inboxUnread,
          },
        }),
        RailLink(h, {
          key: 'rail-schedules',
          props: {
            href: AppRoute.Schedules.href(),
            label: 'Schedules',
            kind: 'schedules',
            active: schedulesActive,
            unread: 0,
          },
        }),
      ),
      h.div.class('mt-auto flex flex-col items-center gap-1.5').children(
        RailLink(h, {
          key: 'rail-settings',
          props: {
            href: AppRoute.Settings.href(),
            label: 'Settings',
            kind: 'settings',
            active: settingsActive,
            unread: 0,
          },
        }),
        SignOutButton(h, { key: 'rail-signout', props: {} }),
      ),
    )
}

function renderBottomNav(
  h: Html.H<typeof AppMessage.Type>,
  route: AppRoute,
  chatUnread: number,
  inboxUnread: number,
) {
  const items = [
    {
      key: 'bot-chat',
      href: AppRoute.Chat.href(),
      label: 'Chat',
      active: isChatRoute(route),
      unread: chatUnread,
      icon: (active: boolean) =>
        MessageSquareIcon(h, { className: 'size-[21px]', strokeWidth: active ? 2 : 1.75 }),
    },
    {
      key: 'bot-inbox',
      href: AppRoute.Inbox.href(),
      label: 'Inbox',
      active: isInboxRoute(route),
      unread: inboxUnread,
      icon: (active: boolean) =>
        InboxIcon(h, { className: 'size-[21px]', strokeWidth: active ? 2 : 1.75 }),
    },
    {
      key: 'bot-schedules',
      href: AppRoute.Schedules.href(),
      label: 'Schedules',
      active: isSchedulesRoute(route),
      unread: 0,
      icon: (active: boolean) =>
        CalendarClockIcon(h, { className: 'size-[21px]', strokeWidth: active ? 2 : 1.75 }),
    },
    {
      key: 'bot-settings',
      href: AppRoute.Settings.href(),
      label: 'Settings',
      active: isSettingsRoute(route),
      unread: 0,
      icon: (active: boolean) =>
        SettingsIcon(h, { className: 'size-[21px]', strokeWidth: active ? 2 : 1.75 }),
    },
  ]

  return h.div
    .class(
      'mobile-bottom-nav pointer-events-none fixed inset-x-0 bottom-[max(0.75rem,env(safe-area-inset-bottom))] z-40 flex justify-center px-3 md:hidden',
    )
    .children(
      h.nav
        .attrs({ 'aria-label': 'Primary' })
        .class(
          'pointer-events-auto flex h-[56px] items-center rounded-[28px] border border-border bg-card/80 p-1 shadow-[var(--shadow-popover)] backdrop-blur-[20px] backdrop-saturate-[1.8]',
        )
        .children(
          items.map(item =>
            h.a
              .key(item.key)
              .attrs({
                href: item.href,
                'aria-label': item.unread > 0 ? `${item.label} (${item.unread})` : item.label,
                'aria-current': item.active ? 'page' : undefined,
              })
              .class(
                cn(
                  'relative grid h-12 w-[68px] place-items-center rounded-full transition-colors',
                  focusRingClassName,
                  item.active
                    ? 'bg-muted text-foreground'
                    : 'text-muted-foreground hover:text-foreground',
                ),
              )
              .children(
                item.icon(item.active),
                item.unread > 0
                  ? h.span
                      .attrs({ 'aria-hidden': 'true' })
                      .class(
                        'absolute top-2 right-3.5 flex min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] leading-[16px] font-semibold text-primary-foreground tabular-nums',
                      )
                      .children(item.unread > 99 ? '99+' : String(item.unread))
                  : null,
              ),
          ),
        ),
    )
}
