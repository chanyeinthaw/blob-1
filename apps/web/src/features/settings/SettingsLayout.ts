import { Schema } from 'effect'
import { Html } from 'effect/ui/html'

import { ColorIcon, LineIcon } from '~/components/Icon'
import { PhoneBackButton, PhoneHeader } from '~/components/layout/Phone'
import { SignOutButton } from '~/components/layout/Shell'
import { SplitGroupLabel, SplitItem } from '~/components/layout/SplitPage'
import { BackupsPage } from '~/features/backups/BackupsPage'
import { SkillsPage } from '~/features/skills/SkillsPage'
import { AttentionPage } from '~/features/attention/AttentionPage'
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
  providers: 'Models',
  attention: 'Attention',
  discord: 'Discord',
  slack: 'Slack',
  webhooks: 'Webhooks',
  browser: 'Browser',
  skills: 'Skills',
  secrets: 'Secrets',
  mcp: 'MCP',
  backups: 'Backups & Security',
} as const satisfies Record<SettingsSection, string>

const ITEMS = {
  general: AppRoute.SettingsGeneral.href(),
  models: AppRoute.SettingsModels.href(),
  skills: AppRoute.SettingsSkills.href(),
  attention: AppRoute.SettingsAttention.href(),
  browser: AppRoute.SettingsBrowser.href(),
  discord: AppRoute.SettingsDiscord.href(),
  slack: AppRoute.SettingsSlack.href(),
  webhooks: AppRoute.SettingsWebhooks.href(),
  mcp: AppRoute.SettingsMcp.href(),
  secrets: AppRoute.SettingsSecrets.href(),
  backups: AppRoute.SettingsBackups.href(),
} as const satisfies Partial<Record<SettingsSection, string>>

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
    const current = isIndex ? 'general' : section === 'providers' ? 'models' : section
    const cardClass =
      'shrink-0 overflow-hidden rounded-[26px] border border-black/[0.08] bg-card md:contents'
    /** On a phone the coloured rows of one card, and in the sidebar plain lines. */
    const card = (sections: ReadonlyArray<keyof typeof ITEMS>) =>
      h.div.class(cardClass).children(
        sections.map(id =>
          h.div
            // A phone has these two under More.
            .class(cn('md:contents', (id === 'skills' || id === 'browser') && 'hidden'))
            .children(
              SplitItem(h, {
                key: `nav-${id}`,
                href: ITEMS[id],
                label: SECTION_TITLES[id],
                icon: h.span
                  .class('contents')
                  .children(
                    ColorIcon(h, id, 'size-7 md:hidden'),
                    LineIcon(h, id, 'hidden size-3.5 md:inline-block'),
                  ),
                isActive: current === id,
              }),
            ),
        ),
      )

    const sidebar = h.aside
      .class(
        cn(
          'flex min-h-0 min-w-0 flex-col bg-background md:w-[236px] md:flex-none md:bg-shelf',
          isIndex ? 'flex-1 md:flex-none' : 'hidden md:flex',
        ),
      )
      .children(
        PhoneHeader(h, {
          left: PhoneBackButton(h, AppRoute.More.href(), 'Back to More'),
          middle: h.span.children('Settings'),
        }),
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
            'flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto overscroll-contain px-4 pt-3 pb-[calc(1.5rem+var(--mobile-nav-clearance))] md:gap-0.5 md:border-l md:border-border md:px-3 md:pt-1 md:pb-6',
          )
          .children(
            card(['general', 'models', 'skills', 'attention', 'browser']),
            h.div.class('hidden md:block').children(SplitGroupLabel(h, 'Integrations')),
            card(['discord', 'slack', 'webhooks', 'mcp']),
            card(['secrets', 'backups']),
            h.div
              .class(cn(cardClass, 'md:hidden'))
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
            'relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background md:bg-transparent',
            isIndex ? 'hidden md:flex' : 'flex',
          ),
        )
        .children(
          PhoneHeader(h, {
            left:
              section === 'skills' || section === 'browser'
                ? PhoneBackButton(h, AppRoute.More.href(), 'Back to More')
                : PhoneBackButton(h, AppRoute.Settings.href(), 'Back to Settings'),
            middle: h.h2.class('truncate').children(title),
          }),
          content,
        ),
    )
  },
})
