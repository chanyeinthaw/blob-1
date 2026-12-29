import { Schema } from 'effect'
import { Html } from 'effect/ui/html'

import {
  ChevronLeftIcon,
  CpuIcon,
  HardDriveIcon,
  EyeIcon,
  GlobeIcon,
  HashIcon,
  KeyRoundIcon,
  MessageSquareIcon,
  PlugIcon,
  PuzzleIcon,
  SendIcon,
  SlidersHorizontalIcon,
  SparklesIcon,
} from '~/components/icons'
import { focusRingClassName } from '~/components/layout/Page'
import { PhoneHeader } from '~/components/layout/Phone'
import { SignOutButton } from '~/components/layout/Shell'
import { SplitGroupLabel, SplitItem } from '~/components/layout/SplitPage'
import { BackupsPage } from '~/features/backups/BackupsPage'
import { SkillsPage } from '~/features/skills/SkillsPage'
import { AttentionPage } from '~/features/attention/AttentionPage'
import { BridgesPage } from '~/features/bridges/BridgesPage'
import { BrowserPage } from '~/features/browser/BrowserPage'
import { DiscordPage } from '~/features/discord/DiscordPage'
import { SlackPage } from '~/features/slack/SlackPage'
import { GeneralPage } from '~/features/general/GeneralPage'
import { McpPage } from '~/features/mcp/McpPage'
import { ModelsPage } from '~/features/models/ModelsPage'
import { SecretsPage } from '~/features/secrets/SecretsPage'
import { WebhooksPage } from '~/features/webhooks/WebhooksPage'
import { cn } from '~/lib/utils'
import { AppRoute } from '~/routes'

export const SettingsSection = Schema.Literals([
  'index',
  'general',
  'models',
  'providers',
  'attention',
  'discord',
  'slack',
  'bridges',
  'webhooks',
  'browser',
  'skills',
  'secrets',
  'mcp',
  'backups',
])
export type SettingsSection = typeof SettingsSection.Type

const SECTION_TITLES = {
  index: 'General',
  general: 'General',
  models: 'Models',
  providers: 'Providers',
  attention: 'Attention',
  discord: 'Discord',
  slack: 'Slack',
  bridges: 'Bridges',
  webhooks: 'Webhooks',
  browser: 'Browser',
  skills: 'Skills',
  secrets: 'Secrets',
  mcp: 'MCP',
  backups: 'Backups & Security',
} as const satisfies Record<SettingsSection, string>

function renderSettingsContent(
  h: Html.H<never>,
  opts: {
    readonly section: SettingsSection
    readonly modelsEnabledFilter: boolean | undefined
  },
) {
  if (opts.section === 'models') {
    return ModelsPage(h, {
      key: 'settings-models',
      props:
        opts.modelsEnabledFilter !== undefined
          ? { initialTab: 'models', enabledFilter: opts.modelsEnabledFilter }
          : { initialTab: 'models' },
    })
  }
  if (opts.section === 'providers') {
    return ModelsPage(h, {
      key: 'settings-providers',
      props: { initialTab: 'providers' },
    })
  }
  const simplePages = {
    index: () => GeneralPage(h, { key: 'settings-general' }),
    general: () => GeneralPage(h, { key: 'settings-general' }),
    skills: () => SkillsPage(h, { key: 'settings-skills' }),
    secrets: () => SecretsPage(h, { key: 'settings-secrets' }),
    mcp: () => McpPage(h, { key: 'settings-mcp' }),
    backups: () => BackupsPage(h, { key: 'settings-backups' }),
    attention: () => AttentionPage(h, { key: 'settings-attention' }),
    discord: () => DiscordPage(h, { key: 'settings-discord' }),
    slack: () => SlackPage(h, { key: 'settings-slack' }),
    bridges: () => BridgesPage(h, { key: 'settings-bridges' }),
    browser: () => BrowserPage(h, { key: 'settings-browser' }),
    webhooks: () => WebhooksPage(h, { key: 'settings-webhooks' }),
  }
  return simplePages[opts.section]()
}

export const SettingsLayout = Html.component({
  name: 'SettingsLayout',
  props: Schema.Struct({
    section: SettingsSection,
    modelsEnabledFilter: Schema.optional(Schema.Boolean),
  }),
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: {},
  view: h => {
    const section = h.props.section
    const isIndex = section === 'index'
    const title = SECTION_TITLES[section]
    const iconCls = 'size-[18px] shrink-0 md:size-3.5'

    const sidebar = h.aside
      .class(
        cn(
          'flex min-h-0 min-w-0 flex-col bg-background md:w-[236px] md:flex-none md:bg-shelf',
          isIndex ? 'flex-1 md:flex-none' : 'hidden md:flex',
        ),
      )
      .children(
        PhoneHeader(h, { middle: h.span.children('Settings') }),
        h.header
          .class('hidden h-[38px] shrink-0 items-center px-[9px] md:flex')
          .children(
            h.h1
              .class(
                'mr-auto truncate text-[17px] font-semibold tracking-[-0.01em] text-foreground md:text-[13px]',
              )
              .children('Settings'),
          ),
        h.nav
          .attrs({ 'aria-label': 'Settings navigation' })
          .class(
            'flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto overscroll-contain px-2.5 pt-2 pb-[calc(1rem+var(--mobile-nav-clearance))] md:border-l md:border-border md:px-3 md:pt-1 md:pb-6',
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
            SplitItem(h, {
              key: 'nav-attention',
              href: AppRoute.SettingsAttention.href(),
              label: 'Attention',
              icon: EyeIcon(h, { className: iconCls, strokeWidth: 1.75 }),
              isActive: section === 'attention',
            }),
            SplitItem(h, {
              key: 'nav-browser',
              href: AppRoute.SettingsBrowser.href(),
              label: 'Browser',
              icon: GlobeIcon(h, { className: iconCls, strokeWidth: 1.75 }),
              isActive: section === 'browser',
            }),
            SplitGroupLabel(h, 'Integrations'),
            SplitItem(h, {
              key: 'nav-discord',
              href: AppRoute.SettingsDiscord.href(),
              label: 'Discord',
              icon: MessageSquareIcon(h, { className: iconCls, strokeWidth: 1.75 }),
              isActive: section === 'discord',
            }),
            SplitItem(h, {
              key: 'nav-slack',
              href: AppRoute.SettingsSlack.href(),
              label: 'Slack',
              icon: HashIcon(h, { className: iconCls, strokeWidth: 1.75 }),
              isActive: section === 'slack',
            }),
            SplitItem(h, {
              key: 'nav-bridges',
              href: AppRoute.SettingsBridges.href(),
              label: 'Bridges',
              icon: PuzzleIcon(h, { className: iconCls, strokeWidth: 1.75 }),
              isActive: section === 'bridges',
            }),
            SplitItem(h, {
              key: 'nav-webhooks',
              href: AppRoute.SettingsWebhooks.href(),
              label: 'Webhooks',
              icon: SendIcon(h, { className: iconCls, strokeWidth: 1.75 }),
              isActive: section === 'webhooks',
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
            h.div
              .class('mt-6 border-t border-border/70 pt-3 md:hidden')
              .children(SignOutButton(h, { key: 'mobile-signout', props: { row: true } })),
          ),
      )

    const content = renderSettingsContent(h, {
      section,
      modelsEnabledFilter: h.props.modelsEnabledFilter,
    })

    return h.div.class('flex min-h-0 min-w-0 flex-1 flex-row bg-background md:bg-shelf').children(
      sidebar,
      h.section
        .class(
          cn(
            'flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background md:bg-transparent',
            isIndex ? 'hidden md:flex' : 'flex',
          ),
        )
        .children(
          h.header.class('flex h-16 shrink-0 items-center gap-1 px-2 md:hidden').children(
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
