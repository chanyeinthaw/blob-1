import { Api } from '@blob-1/client/api'
import { ExtensionItem } from '@blob-1/contracts'
import { Effect, Schema } from 'effect'
import { Command, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import {
  ChevronLeftIcon,
  CpuIcon,
  HardDriveIcon,
  KeyRoundIcon,
  PlugIcon,
  PuzzleIcon,
  SlidersHorizontalIcon,
  SparklesIcon,
} from '~/components/icons'
import { focusRingClassName } from '~/components/layout/Page'
import { SignOutButton } from '~/components/layout/Shell'
import { SplitGroupLabel, SplitItem } from '~/components/layout/SplitPage'
import { BackupsPage } from '~/features/backups/BackupsPage'
import { SkillsPage } from '~/features/bots/BotSkillsPage'
import { ExtensionsPage } from '~/features/extensions/ExtensionsPage'
import { GeneralPage } from '~/features/general/GeneralPage'
import { McpPage } from '~/features/mcp/McpPage'
import { ModelsPage } from '~/features/models/ModelsPage'
import { SecretsPage } from '~/features/secrets/SecretsPage'
import { MiniApp } from '~/features/workspace/MiniApp'
import { changeSubscription } from '~/lib/runtime'
import { cn } from '~/lib/utils'
import { AppRoute } from '~/routes'

export const SettingsSection = Schema.Literals([
  'index',
  'general',
  'models',
  'providers',
  'extensions',
  'extensionApp',
  'skills',
  'secrets',
  'mcp',
  'backups',
])
export type SettingsSection = typeof SettingsSection.Type

const SettingsMessage = UiSchema.TaggedEnum({
  LoadedApps: { apps: Schema.Array(ExtensionItem) },
  RefreshApps: {},
})

export class FetchSettingsApps extends Command.Service<FetchSettingsApps>()('settings/FetchApps', {
  success: SettingsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return () =>
        api.request('extensions.list', { icons: true }).pipe(
          Effect.match({
            onSuccess: ({ extensions }) =>
              SettingsMessage.LoadedApps({
                apps: extensions.filter(e => e.app !== undefined && e.enabled),
              }),
            onFailure: () => SettingsMessage.LoadedApps({ apps: [] }),
          }),
        )
    }),
  )
}

const SECTION_TITLES = {
  index: 'General',
  general: 'General',
  models: 'Models',
  providers: 'Providers',
  extensions: 'Extensions',
  skills: 'Skills',
  secrets: 'Secrets',
  mcp: 'MCP',
  backups: 'Backups & Security',
} as const satisfies Record<Exclude<SettingsSection, 'extensionApp'>, string>

function sectionTitle(
  section: SettingsSection,
  appId?: string,
  apps?: ReadonlyArray<ExtensionItem>,
) {
  if (section === 'extensionApp') {
    const found = apps?.find(a => a.id === appId)
    return found?.app?.title ?? found?.name ?? appId ?? 'Extension'
  }
  return SECTION_TITLES[section]
}

function renderExtensionSidebarIcon(
  h: Html.H<typeof SettingsMessage.Type>,
  extension: ExtensionItem,
  iconCls: string,
) {
  const icon = extension.app?.icon
  const background = extension.app?.iconBackground
  if (icon) {
    const badge = h.span
      .attrs({ 'aria-hidden': 'true' })
      .class(
        'grid size-4 shrink-0 place-items-center overflow-hidden rounded-[4px] ring-1 ring-black/5 ring-inset',
      )
    const styled = background ? badge.style({ backgroundColor: background }) : badge
    return styled.children(
      h.img
        .attrs({ src: icon, alt: '' })
        .class(cn('object-contain', background ? 'size-3/4' : 'size-full')),
    )
  }
  return PuzzleIcon(h, { className: iconCls, strokeWidth: 1.75 })
}

function renderSettingsContent(
  h: Html.H<typeof SettingsMessage.Type>,
  opts: {
    readonly section: SettingsSection
    readonly extId: string | undefined
    readonly title: string
    readonly modelsEnabledFilter: boolean | undefined
    readonly extensionsFilter: string | undefined
  },
) {
  if (opts.section === 'models') {
    return ModelsPage(h, {
      key: 'settings-models',
      props:
        opts.modelsEnabledFilter !== undefined
          ? { initialTab: 'models', enabledFilter: opts.modelsEnabledFilter }
          : { initialTab: 'models' },
      onEmit: { FinishedSetup: () => undefined },
    })
  }
  if (opts.section === 'providers') {
    return ModelsPage(h, {
      key: 'settings-providers',
      props: { initialTab: 'providers' },
      onEmit: { FinishedSetup: () => undefined },
    })
  }
  if (opts.section === 'extensions') {
    return ExtensionsPage(h, {
      key: 'settings-extensions',
      props: opts.extensionsFilter !== undefined ? { filter: opts.extensionsFilter } : {},
    })
  }
  if (opts.section === 'extensionApp') {
    return opts.extId
      ? MiniApp(h, { key: `mini-app-${opts.extId}`, props: { id: opts.extId, title: opts.title } })
      : ExtensionsPage(h, { key: 'settings-extensions-fallback', props: {} })
  }
  const simplePages = {
    index: () => GeneralPage(h, { key: 'settings-general' }),
    general: () => GeneralPage(h, { key: 'settings-general' }),
    skills: () => SkillsPage(h, { key: 'settings-skills' }),
    secrets: () => SecretsPage(h, { key: 'settings-secrets' }),
    mcp: () => McpPage(h, { key: 'settings-mcp' }),
    backups: () => BackupsPage(h, { key: 'settings-backups' }),
  }
  return simplePages[opts.section]()
}

export const SettingsLayout = Html.component({
  name: 'SettingsLayout',
  props: Schema.Struct({
    section: SettingsSection,
    extensionId: Schema.optional(Schema.String),
    modelsEnabledFilter: Schema.optional(Schema.Boolean),
    extensionsFilter: Schema.optional(Schema.String),
  }),
  model: Schema.Struct({
    apps: Schema.Array(ExtensionItem),
  }),
  message: SettingsMessage,
}).make({
  init: $ => $.set({ apps: [] }).run(FetchSettingsApps.make()),
  subscriptions: () => [changeSubscription('extensions', SettingsMessage.RefreshApps())],
  update: {
    LoadedApps: (_, { apps }) => ({ apps }),
    RefreshApps: $ => $.run(FetchSettingsApps.make()),
  },
  view: (h, model) => {
    const section = h.props.section
    const isIndex = section === 'index'
    const extId = h.props.extensionId
    const title = sectionTitle(section, extId, model.apps)
    const iconCls = 'size-[18px] shrink-0 md:size-3.5'

    const sidebar = h.aside
      .class(
        cn(
          'flex min-h-0 min-w-0 flex-col bg-background md:w-[236px] md:flex-none md:border-l md:border-border md:bg-shelf',
          isIndex ? 'flex-1 md:flex-none' : 'hidden md:flex',
        ),
      )
      .children(
        h.header
          .class(
            'flex h-[52px] shrink-0 items-center border-b border-border/70 px-4 md:h-12 md:border-b-0 md:px-4 md:pt-3.5 md:pb-2',
          )
          .children(
            h.h1
              .class(
                'mr-auto truncate text-[17px] font-semibold tracking-[-0.01em] text-foreground md:text-[13px] md:font-medium',
              )
              .children('Settings'),
          ),
        h.nav
          .attrs({ 'aria-label': 'Settings navigation' })
          .class(
            'flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto overscroll-contain px-2.5 pt-2 pb-[calc(1rem+var(--mobile-nav-clearance))] md:px-3 md:pt-1 md:pb-6',
          )
          .children(
            SplitItem(h, {
              key: 'nav-general',
              href: AppRoute.SettingsGeneral.href(),
              label: 'General',
              icon: SlidersHorizontalIcon(h, { className: iconCls, strokeWidth: 1.75 }),
              isActive: section === 'general' || section === 'index',
            }),
            SplitItem(h, {
              key: 'nav-models',
              href: AppRoute.SettingsModels.href(),
              label: 'Models',
              icon: CpuIcon(h, { className: iconCls, strokeWidth: 1.75 }),
              isActive: section === 'models' || section === 'providers',
            }),
            SplitItem(h, {
              key: 'nav-skills',
              href: AppRoute.SettingsSkills.href(),
              label: 'Skills',
              icon: SparklesIcon(h, { className: iconCls, strokeWidth: 1.75 }),
              isActive: section === 'skills',
            }),
            SplitGroupLabel(h, 'Integrations'),
            SplitItem(h, {
              key: 'nav-extensions',
              href: AppRoute.SettingsExtensions.href(),
              label: 'Extensions',
              icon: PuzzleIcon(h, { className: iconCls, strokeWidth: 1.75 }),
              isActive: section === 'extensions',
            }),
            SplitItem(h, {
              key: 'nav-mcp',
              href: AppRoute.SettingsMcp.href(),
              label: 'MCP',
              icon: PlugIcon(h, { className: iconCls, strokeWidth: 1.75 }),
              isActive: section === 'mcp',
            }),
            SplitItem(h, {
              key: 'nav-secrets',
              href: AppRoute.SettingsSecrets.href(),
              label: 'Secrets',
              icon: KeyRoundIcon(h, { className: iconCls, strokeWidth: 1.75 }),
              isActive: section === 'secrets',
            }),
            SplitItem(h, {
              key: 'nav-backups',
              href: AppRoute.SettingsBackups.href(),
              label: 'Backups & Security',
              icon: HardDriveIcon(h, { className: iconCls, strokeWidth: 1.75 }),
              isActive: section === 'backups',
            }),
            model.apps.length > 0 ? SplitGroupLabel(h, 'Apps') : null,
            ...model.apps.map(app =>
              SplitItem(h, {
                key: `nav-app-${app.id}`,
                href: AppRoute.SettingsExt.href({ params: { id: app.id } }),
                label: app.app?.title ?? app.name,
                icon: renderExtensionSidebarIcon(h, app, iconCls),
                isActive: section === 'extensionApp' && extId === app.id,
              }),
            ),
            h.div
              .class('mt-6 border-t border-border/70 pt-3 md:hidden')
              .children(SignOutButton(h, { key: 'mobile-signout', props: { row: true } })),
          ),
      )

    const content = renderSettingsContent(h, {
      section,
      extId,
      title,
      modelsEnabledFilter: h.props.modelsEnabledFilter,
      extensionsFilter: h.props.extensionsFilter,
    })

    return h.div.class('flex min-h-0 min-w-0 flex-1 flex-row bg-background md:bg-shelf').children(
      sidebar,
      h.section
        .class(
          cn(
            'linear-canvas @container/calendar flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden md:my-2 md:mr-2',
            isIndex ? 'hidden md:flex' : 'flex',
          ),
        )
        .children(
          h.header
            .class(
              'flex h-[52px] shrink-0 items-center gap-1 border-b border-border/70 px-2 md:hidden',
            )
            .children(
              h.a
                .attrs({ href: AppRoute.Settings.href(), 'aria-label': 'Back to Settings' })
                .class(
                  cn(
                    'grid size-11 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground',
                    focusRingClassName,
                  ),
                )
                .children(ChevronLeftIcon(h, { className: 'size-5', strokeWidth: 1.75 })),
              h.h2
                .class('truncate text-[17px] font-semibold tracking-[-0.01em] text-foreground')
                .children(title),
            ),
          content,
        ),
    )
  },
})
