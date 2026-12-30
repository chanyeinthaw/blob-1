import { Schema } from 'effect'
import { Route, Router } from 'effect/ui'

export const InboxFilter = Schema.Literals(['all', 'notify', 'thread'])
export type InboxFilter = typeof InboxFilter.Type

export const AppRoute = Route.union({
  Login: Route.make('/login'),
  Chat: Route.make('/', {
    /** An earlier message to show. */
    search: { message: Schema.optional(Schema.String) },
  }),
  Thread: Route.make('/t/:threadId', {
    params: { threadId: Schema.String },
  }),
  Tasks: Route.make('/tasks'),
  Search: Route.make('/search'),
  Inbox: Route.make('/inbox', {
    search: { filter: Schema.optional(InboxFilter) },
  }),
  CatchUp: Route.make('/inbox/catch-up'),
  InboxItem: Route.make('/inbox/:id', {
    params: { id: Schema.String },
  }),
  Schedules: Route.make('/schedules'),
  Files: Route.make('/files'),
  File: Route.make('/files/:id', {
    params: { id: Schema.String },
  }),
  Machines: Route.make('/machines'),
  /** What a phone's third tab shows. */
  More: Route.make('/more'),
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
  SettingsAttention: Route.make('/settings/attention'),
  SettingsSlack: Route.make('/settings/slack'),
  SettingsWebhooks: Route.make('/settings/webhooks'),
  SettingsBrowser: Route.make('/settings/browser'),
  NotFound: Route.make('/*'),
})

export type AppRoute = typeof AppRoute.Type

export const AppNavigation = Router.navigable(AppRoute)

export function isSettingsRoute(route: AppRoute): boolean {
  return route._tag.startsWith('Settings')
}

export function isChatRoute(route: AppRoute): boolean {
  return ['Chat', 'Thread', 'Tasks', 'Search'].includes(route._tag)
}

export function isInboxRoute(route: AppRoute): boolean {
  return ['Inbox', 'InboxItem', 'CatchUp'].includes(route._tag)
}

export function isFilesRoute(route: AppRoute): boolean {
  return ['Files', 'File'].includes(route._tag)
}

export function isSchedulesRoute(route: AppRoute): boolean {
  return route._tag === 'Schedules'
}
