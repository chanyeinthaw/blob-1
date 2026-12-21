import { Api } from '@blob-1/client/api'
import { getDesktopBridge } from '@blob-1/client/serverUrl'
import { Session } from '@blob-1/client/session'
import { UnreadSummary } from '@blob-1/contracts'
import { Effect, Layer, Queue, Schema, Stream } from 'effect'
import { KeyValueStore } from 'effect/persistence'
import { AsyncResult } from 'effect/reactivity'
import { Command, Component, Head, Router, Subscription, UiSchema } from 'effect/ui'
import { Html, HtmlHead } from 'effect/ui/html'
import { Tooltip } from 'effect/ui/kit'

import { BlobTile } from '~/components/BlobMark'
import { CalendarClockIcon, InboxIcon, MessageSquareIcon, SettingsIcon } from '~/components/icons'
import { PageError, ReconnectingBanner, focusRingClassName } from '~/components/layout/Page'
import { AttachViewportShell, DesktopUpdateButton, SignOutButton } from '~/components/layout/Shell'
import { tooltipPopupClass, topLayerResetClass } from '~/components/ui/styles'
import { InboxPage } from '~/features/inbox/InboxPage'
import { ModelsPage } from '~/features/models/ModelsPage'
import { SchedulesPage } from '~/features/schedules/SchedulesPage'
import { ServerConnectScreen } from '~/features/session/ServerConnectScreen'
import { SignInScreen } from '~/features/session/SignInScreen'
import { SettingsLayout, type SettingsSection } from '~/features/settings/SettingsLayout'
import { WebChatPage } from '~/features/webchat/WebChatPage'
import {
  BADGE_FAVICON,
  CLEAN_FAVICON,
  formatTabTitle,
  showBrowserNotification,
  syncDesktopUnreadCount,
} from '~/lib/notifications'
import {
  AuthenticatedQueryLayer,
  ChatUnreadQuery,
  ModelsQuery,
  clearPersistedQueries,
  prefetchAllQueries,
  queryErrorMessage,
  queryValue,
} from '~/lib/queries'
import { connectionStatusSubscription, unauthorizedSubscription } from '~/lib/runtime'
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
  OpenedServerPrompt: {},
  ServerConnected: {},
  CancelledServerPrompt: {},
  DesktopNavigateRequested: { url: Schema.String },
})

export class CheckAppSession extends Command.Service<CheckAppSession>()('app/CheckSession', {
  success: AppMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      const session = yield* Session
      return () =>
        session.state.pipe(
          Effect.tap(state => (state === 'authenticated' ? api.reconnect : Effect.void)),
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

export class DisconnectAppApi extends Command.Service<DisconnectAppApi>()('app/DisconnectApi') {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      const kvs = yield* KeyValueStore.KeyValueStore
      return () =>
        Effect.gen(function* () {
          yield* api.disconnect
          yield* clearPersistedQueries.pipe(Effect.provideService(KeyValueStore.KeyValueStore, kvs))
        })
    }),
  )
}

export class NavigateUrl extends Command.Service<NavigateUrl>()('app/NavigateUrl', {
  args: { url: Schema.String },
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const router = yield* Router.Router
      return ({ url }) => router.navigate(url).pipe(Effect.asVoid)
    }),
  )
}

const WorkspaceMessage = UiSchema.TaggedEnum({
  ModelsSettled: { hasMain: Schema.Boolean },
  RetryModels: {},
  FinishedSetup: {},
  UnreadUpdated: { summary: UnreadSummary },
  ConnectionChanged: { connected: Schema.Boolean },
})

class PrefetchWorkspaceQueries extends Command.Service<PrefetchWorkspaceQueries>()(
  'app/PrefetchWorkspaceQueries',
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const ctx = yield* Effect.context<Effect.Services<typeof prefetchAllQueries>>()
      return () => prefetchAllQueries.pipe(Effect.provide(ctx))
    }),
  )
}

class RetryModelsQuery extends Command.Service<RetryModelsQuery>()('app/RetryModelsQuery') {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const ctx =
        yield* Effect.context<Effect.Services<ReturnType<typeof ModelsQuery.invalidate>>>()
      return () => ModelsQuery.invalidate().pipe(Effect.provide(ctx))
    }),
  )
}

const SyncDesktopBadgeCommand = Command.make(
  'app/SyncDesktopBadge',
  { args: { count: Schema.Int } },
  ({ count }) => Effect.sync(() => syncDesktopUnreadCount(count)),
)

class MaybeNotifyBrowser extends Command.Service<MaybeNotifyBrowser>()('app/MaybeNotifyBrowser', {
  args: {
    latest: Schema.Struct({
      id: Schema.Int,
      kind: Schema.Literals(['chat', 'thread', 'notify']),
      title: Schema.String,
      body: Schema.String,
      url: Schema.String,
    }),
  },
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const router = yield* Router.Router
      const services = yield* Effect.context<never>()
      const runFork = Effect.runForkWith(services)
      return ({ latest }) =>
        Effect.sync(() => {
          showBrowserNotification(latest, url => {
            runFork(router.navigate(url).pipe(Effect.asVoid))
          })
        })
    }),
  )
}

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

const AuthenticatedWorkspaceInner = Html.component({
  name: 'AuthenticatedWorkspace',
  props: Schema.Struct({
    route: AppRoute,
  }),
  model: Schema.Struct({
    setupChecked: Schema.Boolean,
    needsSetup: Schema.Boolean,
    prefetched: Schema.Boolean,
    lastSeenNotifId: Schema.NullOr(Schema.Int),
    connected: Schema.Boolean,
    everConnected: Schema.Boolean,
  }),
  message: WorkspaceMessage,
  queries: {
    models: {
      query: ModelsQuery,
      args: () => ({}),
      onChange: result =>
        AsyncResult.isSuccess(result)
          ? WorkspaceMessage.ModelsSettled({ hasMain: result.value.main !== null })
          : undefined,
    },
    unread: {
      query: ChatUnreadQuery,
      args: () => ({}),
      onChange: result =>
        AsyncResult.isSuccess(result)
          ? WorkspaceMessage.UnreadUpdated({ summary: result.value })
          : undefined,
    },
  },
}).make({
  init: () => ({
    setupChecked: false,
    needsSetup: false,
    prefetched: false,
    lastSeenNotifId: null,
    connected: false,
    everConnected: false,
  }),
  subscriptions: () => [
    connectionStatusSubscription(connected => WorkspaceMessage.ConnectionChanged({ connected })),
  ],
  head: ({ queries }) => {
    const unread = queryValue(queries.unread)
    const totalUnread = unread !== undefined ? unread.mainUnread + unread.inboxUnread : 0
    return [
      Head.title(formatTabTitle(totalUnread)),
      HtmlHead.link({
        key: 'favicon',
        rel: 'icon',
        type: 'image/svg+xml',
        href: totalUnread > 0 ? BADGE_FAVICON : CLEAN_FAVICON,
      }),
    ]
  },
  update: {
    ModelsSettled: ($, { hasMain }) => {
      const needsSetup = $.model.setupChecked ? $.model.needsSetup : !hasMain
      const shouldPrefetch = !$.model.prefetched && hasMain
      const next = $.evolve({
        setupChecked: true,
        needsSetup,
        prefetched: $.model.prefetched || shouldPrefetch,
      })
      return shouldPrefetch ? next.run(PrefetchWorkspaceQueries.make().pipe(Command.asNoop)) : next
    },
    RetryModels: $ => $.run(RetryModelsQuery.make().pipe(Command.asNoop)),
    FinishedSetup: $ =>
      $.evolve({ needsSetup: false, prefetched: true }).run(
        PrefetchWorkspaceQueries.make().pipe(Command.asNoop),
      ),
    UnreadUpdated: ($, { summary }) => {
      const total = summary.mainUnread + summary.inboxUnread
      const latest = summary.latest
      const latestId = latest?.id ?? 0
      const prevSeen = $.model.lastSeenNotifId
      const shouldNotify = prevSeen !== null && latest !== null && latestId > prevSeen
      const next = $.evolve({
        lastSeenNotifId: prevSeen === null ? latestId : Math.max(prevSeen, latestId),
      })
      return shouldNotify && latest !== null
        ? next.run(
            SyncDesktopBadgeCommand.make({ count: total }).pipe(Command.asNoop),
            MaybeNotifyBrowser.make({ latest }).pipe(Command.asNoop),
          )
        : next.run(SyncDesktopBadgeCommand.make({ count: total }).pipe(Command.asNoop))
    },
    ConnectionChanged: ($, { connected }) =>
      $.evolve({
        connected,
        everConnected: $.model.everConnected || connected,
      }),
  },
  view: (h, model) => {
    const modelsResult = h.queries.models
    const modelsData = queryValue(modelsResult)
    if (modelsData === undefined) {
      if (AsyncResult.isFailure(modelsResult)) {
        const message = queryErrorMessage(modelsResult, 'Failed to connect')
        return h.div
          .class('flex min-h-0 flex-1 items-center justify-center bg-shelf')
          .children(PageError(h, message, WorkspaceMessage.RetryModels()))
      }
      return h.div.class('flex min-h-0 flex-1')
    }

    const needsSetup = model.setupChecked ? model.needsSetup : modelsData.main === null
    if (needsSetup) {
      return renderNeedsSetup(h)
    }

    const unreadData = queryValue(h.queries.unread)
    const chatUnread = unreadData?.mainUnread ?? 0
    const inboxUnread = unreadData?.inboxUnread ?? 0
    const reconnecting = model.everConnected && !model.connected
    return renderAppShell(h, h.props.route, chatUnread, inboxUnread, reconnecting)
  },
})

const workspaceCommandsLayer = Layer.mergeAll(
  PrefetchWorkspaceQueries.layer,
  RetryModelsQuery.layer,
  MaybeNotifyBrowser.layer,
)

const AuthenticatedWorkspaceLayer = workspaceCommandsLayer.pipe(
  Layer.provideMerge(AuthenticatedQueryLayer),
)

const AuthenticatedWorkspace = Component.provide(
  AuthenticatedWorkspaceInner,
  AuthenticatedWorkspaceLayer,
  { local: true },
)

const desktopSwitchServerSubscription = Subscription.make(
  'desktop-switch-server',
  Stream.callback<typeof AppMessage.Type>(
    Effect.fnUntraced(function* (queue) {
      const desktop = getDesktopBridge()
      if (!desktop) return
      const unsub = desktop.onSwitchServer(() => {
        Queue.offerUnsafe(queue, AppMessage.OpenedServerPrompt())
      })
      yield* Effect.addFinalizer(() => Effect.sync(unsub))
    }),
  ),
)

const desktopNavigateSubscription = Subscription.make(
  'desktop-navigate',
  Stream.callback<typeof AppMessage.Type>(
    Effect.fnUntraced(function* (queue) {
      const desktop = getDesktopBridge()
      if (!desktop) return
      const unsub = desktop.onNavigate(url => {
        Queue.offerUnsafe(queue, AppMessage.DesktopNavigateRequested({ url }))
      })
      yield* Effect.addFinalizer(() => Effect.sync(unsub))
    }),
  ),
)

export const App = Html.component({
  name: 'App',
  props: Schema.Struct({
    route: AppRoute,
  }),
  model: Schema.Struct({
    route: AppRoute,
    serverPrompt: Schema.Boolean,
    authStatus: Schema.Literals(['checking', 'authenticated', 'unauthenticated']),
    sessionEpoch: Schema.Int,
  }),
  message: AppMessage,
}).make({
  init: $ => {
    const desktop = getDesktopBridge()
    const needsServerUrl = desktop !== null && desktop.getServerUrlSync() === null
    const signedIn = !needsServerUrl && isConfirmedSignedIn()
    const base = $.set({
      route: $.props.route,
      serverPrompt: needsServerUrl,
      authStatus: signedIn ? 'authenticated' : 'checking',
      sessionEpoch: 0,
    })
    return needsServerUrl ? base : base.run(CheckAppSession.make())
  },
  head: () => [Head.title('Blob-1')],
  subscriptions: $ => {
    const isDesktop = getDesktopBridge() !== null
    const authed = !$.model.serverPrompt && $.model.authStatus === 'authenticated'
    return [
      Router.subscription(AppRoute, $.model.route, route => AppMessage.RouteChanged({ route })),
      isDesktop ? desktopSwitchServerSubscription : false,
      isDesktop ? desktopNavigateSubscription : false,
      authed ? unauthorizedSubscription(AppMessage.BecameUnauthorized()) : false,
    ]
  },
  update: {
    RouteChanged: ($, { route }) => {
      if (route._tag === 'NotFound') {
        return $.evolve({ route }).run(AppNavigation.Chat.replace().pipe(Command.asNoop))
      }
      if (route._tag === 'Login' && !isConfirmedSignedIn()) {
        return $.evolve({
          route,
          authStatus: 'unauthenticated',
          sessionEpoch: $.model.sessionEpoch + 1,
        })
      }
      if (route._tag !== 'Login' && $.model.authStatus === 'unauthenticated') {
        return $.evolve({ route }).run(AppNavigation.Login.replace().pipe(Command.asNoop))
      }
      return $.evolve({ route })
    },
    Authenticated: $ => {
      markSignedIn()
      const next = $.evolve({ authStatus: 'authenticated' })
      return $.model.route._tag === 'Login'
        ? next.run(AppNavigation.Chat.replace().pipe(Command.asNoop))
        : next
    },
    BecameUnauthorized: $ => {
      clearSignedIn()
      const next = $.evolve({
        authStatus: 'unauthenticated',
        sessionEpoch: $.model.sessionEpoch + 1,
      })
      return $.model.route._tag === 'Login'
        ? next.run(DisconnectAppApi.make().pipe(Command.asNoop))
        : next.run(
            DisconnectAppApi.make().pipe(Command.asNoop),
            AppNavigation.Login.replace().pipe(Command.asNoop),
          )
    },
    OpenedServerPrompt: $ => $.evolve({ serverPrompt: true }),
    CancelledServerPrompt: $ => $.evolve({ serverPrompt: false }),
    ServerConnected: $ => {
      clearSignedIn()
      return $.evolve({
        serverPrompt: false,
        authStatus: 'checking',
        sessionEpoch: $.model.sessionEpoch + 1,
      }).run(DisconnectAppApi.make().pipe(Command.asNoop), CheckAppSession.make())
    },
    DesktopNavigateRequested: ($, { url }) => $.run(NavigateUrl.make({ url }).pipe(Command.asNoop)),
    SessionChecked: ($, { authenticated }) => {
      if (!authenticated) {
        const next = $.evolve({
          authStatus: 'unauthenticated',
          sessionEpoch: $.model.sessionEpoch + 1,
        })
        return $.model.route._tag === 'Login'
          ? next
          : next.run(AppNavigation.Login.replace().pipe(Command.asNoop))
      }
      if ($.model.route._tag === 'Login') {
        return $.evolve({ authStatus: 'authenticated' }).run(
          AppNavigation.Chat.replace().pipe(Command.asNoop),
        )
      }
      return $.evolve({ authStatus: 'authenticated' })
    },
  },
  view: (h, model) => {
    const isMacDesktop =
      getDesktopBridge() !== null && /\bMacintosh\b/i.test(globalThis.navigator?.userAgent ?? '')
    return h.div
      .attrs(isMacDesktop ? { 'data-desktop-macos': 'true' } : {})
      .class(isMacDesktop ? 'app-shell flex flex-col bg-shelf' : 'app-shell flex')
      .onMount(AttachViewportShell())
      .children(
        isMacDesktop ? h.div.class('desktop-titlebar').attrs({ 'aria-hidden': 'true' }) : null,
        renderRootContent(h, model),
      )
  },
})

function renderServerConnect(h: Html.H<typeof AppMessage.Type>) {
  const currentUrl = getDesktopBridge()?.getServerUrlSync() ?? ''
  return ServerConnectScreen(h, {
    key: 'server-connect',
    props: {
      initialUrl: currentUrl,
      canCancel: currentUrl.length > 0,
    },
    onEmit: {
      Connected: () => AppMessage.ServerConnected(),
      Cancelled: () => AppMessage.CancelledServerPrompt(),
    },
  })
}

function renderRootContent(
  h: Html.H<typeof AppMessage.Type>,
  model: {
    readonly route: AppRoute
    readonly serverPrompt: boolean
    readonly authStatus: 'checking' | 'authenticated' | 'unauthenticated'
    readonly sessionEpoch: number
  },
) {
  if (model.serverPrompt) return renderServerConnect(h)

  if (model.route._tag === 'Login' || model.authStatus === 'unauthenticated') {
    return SignInScreen(h, {
      key: 'signin',
      onEmit: {
        Authenticated: () => AppMessage.Authenticated(),
        RequestedSwitchServer: () => AppMessage.OpenedServerPrompt(),
      },
    })
  }

  if (model.authStatus === 'checking') {
    return null
  }

  return AuthenticatedWorkspace(h, {
    key: `session-${model.sessionEpoch}`,
    props: { route: model.route },
  })
}

function renderAppShell(
  h: Html.H<typeof WorkspaceMessage.Type>,
  route: AppRoute,
  chatUnread: number,
  inboxUnread: number,
  reconnecting: boolean,
) {
  const showFloatingNav = !isSettingsRoute(route) || route._tag === 'Settings'
  return h.div
    .attrs({ 'data-mobile-nav': showFloatingNav ? 'visible' : 'hidden' })
    .class('flex min-h-0 min-w-0 flex-1 flex-col bg-background md:flex-row md:bg-shelf')
    .children(
      renderIconRail(h, route, chatUnread, inboxUnread),
      h.main
        .class('relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden')
        .children(reconnecting ? ReconnectingBanner(h) : null, renderRouteView(h, route)),
      showFloatingNav ? renderBottomNav(h, route, chatUnread, inboxUnread) : null,
    )
}

function renderNeedsSetup(h: Html.H<typeof WorkspaceMessage.Type>) {
  return h.main.class('relative size-full bg-shelf').children(
    h.div
      .class('absolute top-3 right-3')
      .children(SignOutButton(h, { key: 'setup-signout', props: {} })),
    h.div.class('pointer-events-none absolute inset-0 grid place-items-center px-3 py-6').children(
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
            .class('panel-card flex min-h-0 flex-col overflow-hidden rounded-[24px] bg-background')
            .children(
              ModelsPage(h, {
                key: 'first-run-models',
                props: { setupMode: true },
                onEmit: { FinishedSetup: () => WorkspaceMessage.FinishedSetup() },
              }),
            ),
        ),
    ),
  )
}

function parsePositiveInt(raw: string): number | undefined {
  const n = Number(raw)
  return Number.isInteger(n) && n > 0 ? n : undefined
}

function renderRouteView(h: Html.H<typeof WorkspaceMessage.Type>, route: AppRoute) {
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
  h: Html.H<typeof WorkspaceMessage.Type>,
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
    .class('desktop-rail hidden w-12 shrink-0 flex-col items-center bg-shelf pt-3.5 pb-2.5 md:flex')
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
        DesktopUpdateButton(h, { key: 'rail-update', props: {} }),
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
  h: Html.H<typeof WorkspaceMessage.Type>,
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
