import { type ModelInfo, ModelsPayload, ProviderApi } from '@blob-1/contracts'
import { Html } from 'effect/ui/html'
import { lineIcon } from '~/components/Icon'
import { PlusIcon, SearchIcon, XIcon } from '~/components/icons'
import { EmptyState, rowsClassName, tableRowHoverClassName } from '~/components/layout/Page'
import { PanelNavigation, ToolbarSearch } from '~/components/layout/PanelToolbar'
import { Select } from '~/components/ui/Select'
import { Switch } from '~/components/ui/Switch'
import { buttonClass, inputClass } from '~/components/ui/styles'
import { cn } from '~/lib/utils'
import { ModelsMessage, ModelsTab } from './modelsMessages'

const PAGE_SIZE = 25

const modelsGridClass = (showProvider: boolean) =>
  showProvider
    ? '@xl:grid-cols-[minmax(0,1fr)_104px_132px_56px_52px]'
    : '@xl:grid-cols-[minmax(0,1fr)_132px_56px_52px]'

export function renderModelsToolbar(
  h: Html.H<typeof ModelsMessage.Type>,
  opts: {
    readonly tab: ModelsTab
    readonly providerIds: ReadonlyArray<{ readonly id: string; readonly label: string }>
    readonly enabledFilter: boolean | null
    readonly providerFilter: string
    readonly search: string
  },
) {
  const { tab, providerIds } = opts
  return PanelNavigation(
    h,
    h.div.class('contents min-w-0 flex-1 items-center gap-3 md:flex').children(
      h.h1
        .class(
          'hidden shrink-0 truncate text-[17px] text-foreground md:text-[13px] md:font-medium md:block',
        )
        .children('Models'),
      h.div
        .attrs({ role: 'tablist', 'aria-label': 'Model settings' })
        .class(
          'flex items-center gap-0.5 px-3.5 pb-2 md:h-7 md:rounded-[8px] md:bg-secondary md:p-0.5',
        )
        .children(
          (['providers', 'models', 'roles'] as const).map(t => {
            const active = tab === t
            const label = t === 'providers' ? 'Providers' : t === 'models' ? 'Models' : 'Roles'
            return h.button
              .key(t)
              .attrs({ type: 'button', role: 'tab', 'aria-selected': active ? 'true' : 'false' })
              .class(
                cn(
                  'h-11 rounded-full px-4 text-[17px] font-medium transition-colors md:h-full md:rounded-[6px] md:px-2.5 md:text-[12px]',
                  active
                    ? 'bg-[#ededf0] text-foreground md:bg-card md:shadow-[var(--shadow-card)]'
                    : 'text-muted-foreground hover:text-foreground',
                ),
              )
              .on('click', ModelsMessage.SelectedTab({ tab: t }))
              .children(label)
          }),
        ),
      tab === 'providers'
        ? h.div.class('phone-actions ml-auto').children(
            h.button
              .attrs({ type: 'button' })
              .class(buttonClass({ size: 'sm' }))
              .on('click', ModelsMessage.OpenedAddProvider())
              .children(PlusIcon(h, { className: 'size-3.5' }), 'Add provider'),
          )
        : null,
      tab === 'models'
        ? h.div.class('ml-auto flex min-w-0 items-center gap-1.5 max-md:px-4 max-md:pb-2').children(
            opts.enabledFilter !== null
              ? h.button
                  .attrs({ type: 'button' })
                  .class(buttonClass({ variant: 'secondary', size: 'sm' }))
                  .on('click', ModelsMessage.ClearedEnabledFilter())
                  .children(
                    opts.enabledFilter ? 'Enabled' : 'Disabled',
                    XIcon(h, { className: 'size-3.5' }),
                  )
              : null,
            providerIds.length > 1
              ? Select(h, {
                  key: 'provider-filter',
                  props: {
                    items: [
                      { value: '', label: 'All providers' },
                      ...providerIds.map(({ id, label }) => ({ value: id, label })),
                    ],
                    value: opts.providerFilter,
                    ariaLabel: 'Filter by provider',
                    size: 'sm',
                    triggerClassName: 'w-full md:h-7 md:w-36 md:text-xs',
                  },
                  onEmit: {
                    Changed: ({ value }) =>
                      ModelsMessage.SelectedProviderFilter({ provider: value ?? '' }),
                  },
                })
              : null,
            h.div.class('phone-actions').children(
              ToolbarSearch(h, {
                key: 'models-search',
                props: {
                  label: 'Filter models',
                  value: opts.search,
                  active: opts.providerFilter !== '',
                },
                onEmit: { Changed: ({ value }) => ModelsMessage.UpdatedSearch({ value }) },
              }),
            ),
          )
        : null,
    ),
  )
}

export function renderModelsCatalog(
  h: Html.H<typeof ModelsMessage.Type>,
  models: ModelsPayload,
  state: {
    readonly search: string
    readonly providerFilter: string
    readonly enabledFilter: boolean | null
    readonly page: number
    readonly busy: boolean
    readonly limitDrafts: Record<string, string>
  },
) {
  const entries: Array<{
    readonly provider: string
    readonly api: ProviderApi
    readonly info: ModelInfo
  }> = models.providers
    .filter(p => p.api !== 'decision')
    .flatMap(p => p.models.map(info => ({ provider: p.id, api: p.api, info })))
  const needle = state.search.trim().toLowerCase()
  const filtered = entries.filter(entry => {
    if (state.providerFilter && entry.provider !== state.providerFilter) return false
    if (state.enabledFilter !== null && entry.info.enabled !== state.enabledFilter) return false
    if (
      needle &&
      !entry.info.id.toLowerCase().includes(needle) &&
      !entry.provider.toLowerCase().includes(needle)
    ) {
      return false
    }
    return true
  })

  if (entries.length === 0)
    return EmptyState(h, { icon: lineIcon('models'), text: 'No models yet' })
  if (filtered.length === 0) return EmptyState(h, { icon: SearchIcon, text: 'No models match' })

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))
  const safePage = Math.min(state.page, totalPages - 1)
  const slice = filtered.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE)
  const showProvider = state.providerFilter === ''

  return h.div.class('@container flex flex-col gap-3').children(
    h.div
      .class(
        cn(
          'hidden h-9 items-center gap-x-3 border-b border-border text-[12px] font-medium text-muted-foreground @xl:grid',
          modelsGridClass(showProvider),
        ),
      )
      .children(
        h.span.children('Model'),
        showProvider ? h.span.children('Provider') : null,
        h.span.children('Context'),
        h.span.class('text-right').children('Images'),
        h.span.class('text-right').children('On'),
      ),
    h.ul.class(rowsClassName).children(
      slice.map(({ provider, info }) => {
        const key = `${provider}/${info.id}`
        const limitValue = state.limitDrafts[key] ?? (info.limit !== null ? String(info.limit) : '')
        return h.li
          .key(key)
          .class(
            cn(
              'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 px-4 py-3 md:-mx-2 md:rounded-[6px] md:px-2 md:py-2 @xl:min-h-11 @xl:gap-x-3 @xl:py-1.5',
              modelsGridClass(showProvider),
              tableRowHoverClassName,
            ),
          )
          .children(
            h.span
              .class('truncate md:font-mono text-[17px] text-foreground md:text-sm md:font-medium')
              .children(info.id),
            showProvider
              ? h.span
                  .class(
                    'truncate text-[14px] text-muted-foreground md:font-mono md:text-xs @max-xl:col-span-2 @max-xl:-mt-2',
                  )
                  .children(provider)
              : null,
            h.input
              .attrs({
                'aria-label': `Context limit for ${info.id}`,
                placeholder: info.context ? `${Math.round(info.context / 1000)}k` : 'auto',
              })
              .value(limitValue)
              .disabled(state.busy)
              .class(inputClass('h-10 font-mono md:h-7 md:text-xs'))
              .on('input', ({ value }) => ModelsMessage.UpdatedLimitDraft({ key, value }))
              .on('blur', () =>
                ModelsMessage.CommittedLimit({ provider, model: info.id, raw: limitValue }),
              ),
            h.div.class('flex items-center justify-between gap-2 @xl:justify-end').children(
              h.span
                .class('text-[14px] text-muted-foreground md:text-xs @xl:hidden')
                .children('Images'),
              Switch(h, {
                key: `m-img-${key}`,
                props: {
                  checked: info.images,
                  disabled: state.busy,
                  ariaLabel: `Images for ${info.id}`,
                },
                onEmit: {
                  CheckedChanged: ({ checked }) =>
                    ModelsMessage.RunMutation({
                      mutation: { kind: 'setImages', provider, model: info.id, images: checked },
                    }),
                },
              }),
            ),
            h.div.class('flex justify-end @max-xl:col-start-2 @max-xl:row-start-1').children(
              Switch(h, {
                key: `m-en-${key}`,
                props: {
                  checked: info.enabled,
                  disabled: state.busy,
                  ariaLabel: `Enable ${info.id}`,
                },
                onEmit: {
                  CheckedChanged: ({ checked }) =>
                    ModelsMessage.RunMutation({
                      mutation: { kind: 'setEnabled', provider, model: info.id, enabled: checked },
                    }),
                },
              }),
            ),
          )
      }),
    ),
    totalPages > 1
      ? h.div
          .class(
            'flex items-center justify-between border-t border-border pt-3 text-[14px] text-muted-foreground md:text-xs',
          )
          .children(
            h.span.children(
              `Showing ${safePage * PAGE_SIZE + 1}–${Math.min((safePage + 1) * PAGE_SIZE, filtered.length)} of ${filtered.length}`,
            ),
            h.div.class('flex items-center gap-1').children(
              h.button
                .attrs({ type: 'button' })
                .disabled(safePage === 0)
                .class(buttonClass({ variant: 'outline', size: 'xs' }))
                .on('click', ModelsMessage.ChangedPage({ page: safePage - 1 }))
                .children('Previous'),
              h.button
                .attrs({ type: 'button' })
                .disabled(safePage >= totalPages - 1)
                .class(buttonClass({ variant: 'outline', size: 'xs' }))
                .on('click', ModelsMessage.ChangedPage({ page: safePage + 1 }))
                .children('Next'),
            ),
          )
      : null,
  )
}
