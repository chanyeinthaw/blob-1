import { Schema } from 'effect'
import { Route, Router } from 'effect/ui'

export const InboxFilter = Schema.Literals(['all', 'notify', 'thread'])
export type InboxFilter = typeof InboxFilter.Type

export const AppRoute = Route.union({
  Login: Route.make('/login'),
  Chat: Route.make('/'),
  Thread: Route.make('/t/:threadId', {
    params: { threadId: Schema.String },
  }),
  Tasks: Route.make('/tasks'),
  Search: Route.make('/search'),
  Inbox: Route.make('/inbox', {
    search: { filter: Schema.optional(InboxFilter) },
  }),
  CatchUp: Route.make('/inbox/discord'),
  InboxItem: Route.make('/inbox/:id', {
    params: { id: Schema.String },
  }),
  Schedules: Route.make('/schedules'),
  Settings: Route.make('/settings'),
  SettingsGeneral: Route.make('/settings/general'),
  SettingsModels: Route.make('/settings/models', {
    search: {
      enabled: Schema.optional(Schema.Literals(['true', 'false'])),
    },
  }),
  SettingsProviders: Route.make('/settings/providers'),
  SettingsSkills: Route.make('/settings/skills'),
  SettingsSecrets: Route.make('/settings/secrets'),
  SettingsMcp: Route.make('/settings/mcp'),
  SettingsBackups: Route.make('/settings/backups'),
  SettingsDiscord: Route.make('/settings/discord'),
  SettingsWebhooks: Route.make('/settings/webhooks'),
  SettingsSharing: Route.make('/settings/sharing'),
  NotFound: Route.make('/*'),
})

export type AppRoute = typeof AppRoute.Type

export const AppNavigation = Router.navigable(AppRoute)

export function isSettingsRoute(route: AppRoute): boolean {
  return (
    route._tag === 'Settings' ||
    route._tag === 'SettingsGeneral' ||
    route._tag === 'SettingsModels' ||
    route._tag === 'SettingsProviders' ||
    route._tag === 'SettingsSkills' ||
    route._tag === 'SettingsSecrets' ||
    route._tag === 'SettingsMcp' ||
    route._tag === 'SettingsBackups' ||
    route._tag === 'SettingsDiscord' ||
    route._tag === 'SettingsWebhooks' ||
    route._tag === 'SettingsSharing'
  )
}

export function isChatRoute(route: AppRoute): boolean {
  return ['Chat', 'Thread', 'Tasks', 'Search'].includes(route._tag)
}

export function isInboxRoute(route: AppRoute): boolean {
  return ['Inbox', 'InboxItem', 'CatchUp'].includes(route._tag)
}

export function isSchedulesRoute(route: AppRoute): boolean {
  return route._tag === 'Schedules'
}
