import { ProviderApi, ProviderItem } from '@blob-1/contracts'
import { Html } from 'effect/ui/html'
import { lineIcon } from '~/components/Icon'
import {
  EmptyState,
  FieldError,
  FieldRow,
  rowsClassName,
  tableRowHoverClassName,
} from '~/components/layout/Page'
import { ProviderIcon, providerName } from '~/components/ProviderIcon'
import { ConfirmDialog } from '~/components/ui/ConfirmDialog'
import { Select } from '~/components/ui/Select'
import { TipButton } from '~/components/ui/TipButton'
import { buttonClass, inputClass } from '~/components/ui/styles'
import { cn } from '~/lib/utils'
import { ModelsMessage } from './modelsMessages'

const API_LABELS = {
  responses: 'Responses',
  completions: 'Chat Completions',
  'opencode-go': 'OpenCode Go',
  decision: 'Decision',
} satisfies Record<ProviderApi, string>

const API_OPTIONS: ReadonlyArray<ProviderApi> = [
  'responses',
  'completions',
  'opencode-go',
  'decision',
]

const API_ITEMS = API_OPTIONS.map(value => ({ value, label: API_LABELS[value] }))

const providersGridClass = '@2xl:grid-cols-[minmax(0,0.8fr)_160px_minmax(0,1.1fr)_72px_58px_92px]'

function isProviderApi(v: string): v is ProviderApi {
  return v === 'responses' || v === 'completions' || v === 'opencode-go' || v === 'decision'
}

export function renderProviderForm(
  h: Html.H<typeof ModelsMessage.Type>,
  draft: {
    readonly id: string
    readonly api: ProviderApi
    readonly baseUrl: string
    readonly apiKey: string
    readonly modelsText: string
  },
  saving: boolean,
  error: string | null,
) {
  return h.form
    .class('space-y-1')
    .on('submit', ModelsMessage.SubmittedAddProvider())
    .children(
      FieldRow(
        h,
        { id: 'prov-id', label: 'Provider ID' },
        h.input
          .attrs({ id: 'prov-id', placeholder: 'openai' })
          .value(draft.id)
          .disabled(saving)
          .class(inputClass('font-mono'))
          .on('input', ({ value }) => ModelsMessage.UpdatedProviderField({ field: 'id', value })),
      ),
      FieldRow(
        h,
        { labelId: 'prov-api-label', label: 'API' },
        Select(h, {
          key: 'prov-api',
          props: {
            items: API_ITEMS,
            value: draft.api,
            disabled: saving,
            ariaLabelledby: 'prov-api-label',
          },
          onEmit: {
            Changed: ({ value }) =>
              value && isProviderApi(value)
                ? ModelsMessage.UpdatedProviderApi({ api: value })
                : undefined,
          },
        }),
      ),
      FieldRow(
        h,
        { id: 'prov-url', label: 'Base URL' },
        h.input
          .attrs({ id: 'prov-url', placeholder: 'https://api.openai.com/v1' })
          .value(draft.baseUrl)
          .disabled(saving)
          .class(inputClass('font-mono'))
          .on('input', ({ value }) =>
            ModelsMessage.UpdatedProviderField({ field: 'baseUrl', value }),
          ),
      ),
      FieldRow(
        h,
        { id: 'prov-key', label: 'API key' },
        h.input
          .attrs({ id: 'prov-key', type: 'password', placeholder: 'Optional' })
          .value(draft.apiKey)
          .disabled(saving)
          .class(inputClass())
          .on('input', ({ value }) =>
            ModelsMessage.UpdatedProviderField({ field: 'apiKey', value }),
          ),
      ),
      FieldRow(
        h,
        { id: 'prov-models', label: 'Models' },
        h.input
          .attrs({ id: 'prov-models', placeholder: 'Optional comma-separated model IDs' })
          .value(draft.modelsText)
          .disabled(saving)
          .class(inputClass('font-mono'))
          .on('input', ({ value }) =>
            ModelsMessage.UpdatedProviderField({ field: 'modelsText', value }),
          ),
      ),
      error ? FieldError(h, error) : null,
      h.div.class('mt-5 flex justify-end gap-2').children(
        h.button
          .attrs({ type: 'button' })
          .disabled(saving)
          .class(buttonClass({ variant: 'ghost' }))
          .on('click', ModelsMessage.ClosedAddProvider())
          .children('Cancel'),
        h.button
          .attrs({ type: 'submit' })
          .disabled(saving || !draft.id.trim() || !draft.baseUrl.trim())
          .class(buttonClass())
          .children(saving ? 'Connecting…' : 'Connect provider'),
      ),
    )
}

function statusLabel(provider: ProviderItem): string {
  if (provider.account != null) return provider.apiKey === 'set' ? 'Signed in' : 'Signed out'
  return provider.apiKey === 'set' ? 'Key saved' : 'No key'
}

/** Whose account it is, or the address: only its host, with the whole of it on hover. */
function connectionCell(h: Html.H<typeof ModelsMessage.Type>, provider: ProviderItem) {
  if (provider.account != null)
    return h.span
      .class('truncate text-[14px] text-muted-foreground md:text-xs')
      .children(provider.account)
  const host = URL.canParse(provider.baseUrl) ? new URL(provider.baseUrl).host : provider.baseUrl
  return h.span
    .class('group/tip relative min-w-0 text-[14px] text-muted-foreground md:text-xs')
    .children(
      h.span.class('block truncate').children(host),
      h.span
        .class(
          'pointer-events-none absolute bottom-full left-0 z-10 mb-1 hidden rounded-md bg-foreground px-2 py-1 whitespace-nowrap text-background group-hover/tip:block',
        )
        .children(provider.baseUrl),
    )
}

export function renderProvidersTable(
  h: Html.H<typeof ModelsMessage.Type>,
  providers: ReadonlyArray<ProviderItem>,
  refreshingId: string | null,
  busy: boolean,
) {
  if (providers.length === 0)
    return EmptyState(h, { icon: lineIcon('models'), text: 'No providers yet' })
  return h.div.class('@container').children(
    h.div
      .class(
        cn(
          'hidden h-9 items-center gap-x-3 border-b border-border text-[12px] font-medium text-muted-foreground @2xl:grid',
          providersGridClass,
        ),
      )
      .children(
        h.span.children('Provider'),
        h.span.children('Type'),
        h.span.children('Connection'),
        h.span.children('Status'),
        h.span.class('text-right').children('Models'),
        h.span,
      ),
    h.ul.class(rowsClassName).children(
      providers.map(provider =>
        h.li
          .key(provider.id)
          .class(
            cn(
              'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 px-4 py-3 md:-mx-2 md:rounded-[6px] md:px-2 md:py-2 @2xl:min-h-11 @2xl:py-1.5',
              providersGridClass,
              tableRowHoverClassName,
            ),
          )
          .children(
            h.span
              .class(
                'flex min-w-0 items-center gap-2.5 text-[17px] text-foreground md:text-sm md:font-medium',
              )
              .children(
                ProviderIcon(h, provider, providers, 'size-7 md:size-4'),
                h.span.class('truncate').children(providerName(provider)),
                h.span
                  .class('text-[14px] font-normal text-muted-foreground tabular-nums @2xl:hidden')
                  .children(String(provider.modelCount)),
              ),
            provider.account != null
              ? h.span.class('text-[14px] md:text-xs').children('Subscription')
              : h.div.class('@max-2xl:col-span-2').children(
                  Select(h, {
                    key: `prov-api-${provider.id}`,
                    props: {
                      items: API_ITEMS,
                      value: provider.api,
                      disabled: busy,
                      ariaLabel: `API for ${provider.id}`,
                      size: 'sm',
                      triggerClassName: 'h-10 w-full md:h-7 md:text-xs',
                    },
                    onEmit: {
                      Changed: ({ value }) =>
                        value && isProviderApi(value) && value !== provider.api
                          ? ModelsMessage.RunMutation({
                              mutation: { kind: 'setProviderApi', id: provider.id, api: value },
                            })
                          : undefined,
                    },
                  }),
                ),
            connectionCell(h, provider),
            h.span
              .class('inline-flex items-center gap-1.5 text-[14px] md:text-xs')
              .children(
                h.span
                  .attrs({ 'aria-hidden': 'true' })
                  .class(
                    cn('size-1.5 rounded-full', provider.apiKey === 'set' ? 'bg-ok' : 'bg-ring'),
                  ),
                h.span.class('text-muted-foreground').children(statusLabel(provider)),
              ),
            h.span
              .class('hidden text-right text-xs text-muted-foreground tabular-nums @2xl:block')
              .children(String(provider.modelCount)),
            h.div
              .class(
                'flex items-center justify-end gap-1 @max-2xl:col-start-2 @max-2xl:row-start-1',
              )
              .children(
                provider.api !== 'decision'
                  ? TipButton(h, {
                      key: `prov-ref-${provider.id}`,
                      props: {
                        tip: 'Refresh models',
                        ariaLabel: `Refresh models for ${provider.id}`,
                        icon: 'refresh-cw',
                        variant: 'ghost',
                        size: 'icon-xs',
                        disabled: refreshingId === provider.id || busy,
                      },
                      onEmit: {
                        Clicked: () =>
                          ModelsMessage.RunMutation({
                            mutation: { kind: 'refreshProvider', id: provider.id },
                          }),
                      },
                    })
                  : null,
                provider.account == null
                  ? TipButton(h, {
                      key: `prov-key-${provider.id}`,
                      props: {
                        tip: 'API key',
                        ariaLabel: `Edit API key for ${provider.id}`,
                        icon: 'key-round',
                        variant: 'ghost',
                        size: 'icon-xs',
                        disabled: busy,
                      },
                      onEmit: { Clicked: () => ModelsMessage.OpenedKeyDialog({ provider }) },
                    })
                  : provider.apiKey === 'set'
                    ? null
                    : h.button
                        .attrs({ type: 'button' })
                        .class(buttonClass({ variant: 'outline', size: 'xs' }))
                        .on('click', ModelsMessage.OpenedPlan({ provider: provider.id }))
                        .children('Sign In'),
                ConfirmDialog(h, {
                  key: `prov-rm-${provider.id}`,
                  props: {
                    title: `Remove ${providerName(provider)}?`,
                    detail:
                      provider.account != null
                        ? 'Blob-1 signs out and stops using this account.'
                        : 'Its stored API key and discovered models will be removed.',
                    confirmLabel: 'Remove',
                    triggerAriaLabel: `Remove ${provider.id}`,
                    triggerVariant: 'ghost',
                    triggerSize: 'icon-xs',
                    icon: 'trash-2',
                    tooltip: provider.account == null ? 'Remove provider' : 'Sign out and remove',
                    disabled: busy,
                    triggerClassName:
                      'text-muted-foreground hover:bg-destructive/10 hover:text-destructive',
                  },
                  onEmit: {
                    Confirmed: () =>
                      ModelsMessage.RunMutation({
                        mutation: { kind: 'removeProvider', id: provider.id },
                      }),
                  },
                }),
              ),
          ),
      ),
    ),
  )
}
