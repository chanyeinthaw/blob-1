import { Api } from '@blob-1/client/api'
import { Session } from '@blob-1/client/session'
import { type ChatPage, UnreadSummary } from '@blob-1/contracts'
import { Effect, Layer, Schema } from 'effect'
import { KeyValueStore } from 'effect/persistence'
import { AsyncResult } from 'effect/reactivity'
import { Command, Component, Head, Router, UiSchema, type View } from 'effect/ui'
import { Html, HtmlHead } from 'effect/ui/html'
import { Tooltip } from 'effect/ui/kit'

import { BlobTile } from '~/components/BlobMark'
import { LineIcon } from '~/components/Icon'
import { MessageSquareIcon } from '~/components/icons'
import { PageError, ReconnectingBanner, focusRingClassName } from '~/components/layout/Page'
import { AttachPhoneMenu, PhoneMenu, PhoneTabs, showsTabs } from '~/components/layout/Phone'
import { AttachViewportShell, SignOutButton } from '~/components/layout/Shell'
import { tooltipPopupClass, topLayerResetClass } from '~/components/ui/styles'
import { CatchUpPage } from '~/features/inbox/CatchUpPage'
import { InboxPage } from '~/features/inbox/InboxPage'
import { FilesPage } from '~/features/files/FilesPage'
import { MachinesPage } from '~/features/machines/MachinesPage'
import { SchedulesPage } from '~/features/schedules/SchedulesPage'
import { MorePage } from '~/features/more/MorePage'
import { SetupPage } from '~/features/setup/SetupPage'
import { SignInScreen } from '~/features/session/SignInScreen'
import { SettingsLayout, type SettingsSection } from '~/features/settings/SettingsLayout'
import { WebChatPage } from '~/features/webchat/WebChatPage'
import {
  BADGE_FAVICON,
  CLEAN_FAVICON,
  formatTabTitle,
  showBrowserNotification,
} from '~/lib/notifications'
import {
  AuthenticatedQueryLayer,
  ChatHistoryQuery,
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
  isFilesRoute,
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
    kind: Schema.Literals(['logo', 'chat', 'inbox', 'schedules', 'files', 'machines', 'settings']),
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
          : LineIcon(h, kind === 'machines' ? 'devices' : kind, 'size-[15px]')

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
  ['SettingsDiscord', 'discord'],
  ['SettingsAttention', 'attention'],
  ['SettingsSlack', 'slack'],
  ['SettingsWebhooks', 'webhooks'],
  ['SettingsBrowser', 'browser'],
])

interface ResolvedSettingsProps {
  readonly section: SettingsSection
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
    chat: { query: ChatHistoryQuery, args: () => ({ limit: 60 }) },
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
      // Finishing the setup ends it, not the first model: the roles are still to be seen.
      const needsSetup = $.model.needsSetup || !hasMain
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
      const latest = summary.latest
      const latestId = latest?.id ?? 0
      const prevSeen = $.model.lastSeenNotifId
      const shouldNotify = prevSeen !== null && latest !== null && latestId > prevSeen
      const next = $.evolve({
        lastSeenNotifId: prevSeen === null ? latestId : Math.max(prevSeen, latestId),
      })
      return shouldNotify && latest !== null
        ? next.run(MaybeNotifyBrowser.make({ latest }).pipe(Command.asNoop))
        : next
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
    return renderAppShell(
      h,
      h.props.route,
      chatUnread,
      inboxUnread,
      queryValue(h.queries.chat),
      reconnecting,
    )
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

export const App = Html.component({
  name: 'App',
  props: Schema.Struct({
    route: AppRoute,
  }),
  model: Schema.Struct({
    route: AppRoute,
    authStatus: Schema.Literals(['checking', 'authenticated', 'unauthenticated']),
    sessionEpoch: Schema.Int,
  }),
  message: AppMessage,
}).make({
  init: $ => {
    return $.set({
      route: $.props.route,
      authStatus: isConfirmedSignedIn() ? 'authenticated' : 'checking',
      sessionEpoch: 0,
    }).run(CheckAppSession.make())
  },
  head: () => [Head.title('Blob-1')],
  subscriptions: $ => {
    const authed = $.model.authStatus === 'authenticated'
    return [
      Router.subscription(AppRoute, $.model.route, route => AppMessage.RouteChanged({ route })),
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
    return h.div
      .class('app-shell flex')
      .onMount(AttachViewportShell())
      .children(renderRootContent(h, model))
  },
})

function renderRootContent(
  h: Html.H<typeof AppMessage.Type>,
  model: {
    readonly route: AppRoute
    readonly authStatus: 'checking' | 'authenticated' | 'unauthenticated'
    readonly sessionEpoch: number
  },
) {
  if (model.route._tag === 'Login' || model.authStatus === 'unauthenticated') {
    return SignInScreen(h, {
      key: 'signin',
      onEmit: {
        Authenticated: () => AppMessage.Authenticated(),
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
  chat: ChatPage | undefined,
  reconnecting: boolean,
) {
  // Other pages are opened from one of these, and go back to it.
  const atRoot = ['Chat', 'Inbox', 'CatchUp', 'More'].includes(route._tag)
  const unread = { chatUnread, inboxUnread }
  return h.div
    .attrs({ 'data-phone-root': atRoot ? 'true' : 'false' })
    .class('relative flex min-h-0 min-w-0 flex-1 flex-col bg-shelf md:flex-row')
    .onMount(AttachPhoneMenu())
    .children(
      renderIconRail(h, route, chatUnread, inboxUnread),
      h.main
        .class(
          'phone-card relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background md:bg-transparent',
        )
        .children(
          reconnecting ? ReconnectingBanner(h) : null,
          renderRouteView(h, route, (chat?.workingTasks ?? 0) + (chat?.runningJobs ?? 0)),
          showsTabs(route) ? PhoneTabs(h, { route, ...unread }) : null,
        ),
      PhoneMenu(h, { ...unread, messages: chat?.messages ?? [] }),
    )
}

function renderNeedsSetup(h: Html.H<typeof WorkspaceMessage.Type>) {
  return h.main.class('relative flex size-full min-h-0 bg-shelf').children(
    h.div
      .class('absolute top-3 right-3')
      .children(SignOutButton(h, { key: 'setup-signout', props: {} })),
    SetupPage(h, {
      key: 'setup',
      onEmit: { Finished: () => WorkspaceMessage.FinishedSetup() },
    }),
  )
}

function parsePositiveInt(raw: string): number | undefined {
  const n = Number(raw)
  return Number.isInteger(n) && n > 0 ? n : undefined
}

function renderInboxRoute(h: Html.H<typeof WorkspaceMessage.Type>, route: AppRoute) {
  if (route._tag === 'CatchUp') return CatchUpPage(h, { key: 'catch-up' })
  if (route._tag === 'InboxItem') {
    const selectedId = parsePositiveInt(route.params.id)
    return InboxPage(h, { key: 'inbox', props: selectedId !== undefined ? { selectedId } : {} })
  }
  const filter = route._tag === 'Inbox' ? route.search.filter : undefined
  return InboxPage(h, { key: 'inbox', props: filter !== undefined ? { filter } : {} })
}

function renderChatRoute(h: Html.H<typeof WorkspaceMessage.Type>, route: AppRoute) {
  if (route._tag === 'Chat') {
    const messageId = parsePositiveInt(route.search.message ?? '')
    return WebChatPage(h, { key: 'webchat', props: messageId !== undefined ? { messageId } : {} })
  }
  if (route._tag === 'Tasks' || route._tag === 'Search') {
    const panel = route._tag === 'Tasks' ? 'tasks' : 'search'
    return WebChatPage(h, { key: 'webchat', props: { panel } })
  }
  if (route._tag === 'Thread') {
    const threadId = parsePositiveInt(route.params.threadId)
    return WebChatPage(h, {
      key: 'webchat',
      props: threadId !== undefined ? { threadId } : {},
    })
  }
  return WebChatPage(h, { key: 'webchat', props: {} })
}

function renderRouteView(
  h: Html.H<typeof WorkspaceMessage.Type>,
  route: AppRoute,
  runningTasks: number,
) {
  if (route._tag === 'More') return MorePage(h, runningTasks)
  if (isInboxRoute(route)) {
    return renderInboxRoute(h, route)
  }
  if (route._tag === 'Schedules') {
    return grown(h, 'schedules', SchedulesPage(h, { key: 'schedules' }))
  }
  if (isFilesRoute(route)) {
    const selected = route._tag === 'File' ? route.params.id : null
    return grown(h, 'files', FilesPage(h, { key: 'files', props: { selected } }))
  }
  if (route._tag === 'Machines') {
    return grown(h, 'machines', MachinesPage(h, { key: 'machines' }))
  }
  const settings = settingsPropsFor(route)
  if (settings !== null) {
    return grown(h, 'settings', SettingsLayout(h, { key: 'settings', props: settings }))
  }
  return renderChatRoute(h, route)
}

/** On a phone, a page that opened from a tile under More. */
function grown<R>(
  h: Html.H<typeof WorkspaceMessage.Type>,
  key: string,
  page: View.Content<typeof WorkspaceMessage.Type, R>,
) {
  return h.div
    .key(key)
    .class('grows flex min-h-0 min-w-0 flex-1 flex-col bg-background md:bg-transparent')
    .children(page)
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
    .class('hidden w-12 shrink-0 flex-col items-center bg-shelf pt-[3px] pb-2.5 md:flex')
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
      h.div.class('mt-1.5 flex flex-col items-center gap-1.5').children(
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
        RailLink(h, {
          key: 'rail-files',
          props: {
            href: AppRoute.Files.href(),
            label: 'Files',
            kind: 'files',
            active: isFilesRoute(route),
            unread: 0,
          },
        }),
        RailLink(h, {
          key: 'rail-machines',
          props: {
            href: AppRoute.Machines.href(),
            label: 'Devices',
            kind: 'machines',
            active: route._tag === 'Machines',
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
