import { Predicate, Schema } from 'effect'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { Combobox } from 'effect/ui/kit'

import { CheckIcon, ChevronDownIcon } from '~/components/icons'
import { cn } from '~/lib/utils'

import { inputClass, selectItemClass, selectPopupClass, topLayerResetClass } from './ui/styles'

export const PickerOption = Schema.Struct({
  value: Schema.String,
  label: Schema.String,
  hint: Schema.optional(Schema.NullOr(Schema.String)),
  group: Schema.optional(Schema.NullOr(Schema.String)),
})

export type PickerOption = typeof PickerOption.Type

const PickerMessage = UiSchema.TaggedEnum({
  Opened: {},
  Closed: {},
  ChangedInput: { inputValue: Schema.String },
  Picked: { value: Schema.String },
})

export const PickerEvents = UiSchema.TaggedEnum({
  Changed: { value: Schema.NullOr(Schema.String) },
})

interface PickerComboProps {
  id?: string
  open: boolean
  value: string | null
  inputValue: string
  items: ReadonlyArray<PickerComboItem>
  filteredItems: ReadonlyArray<PickerComboItem>
  filter: 'none'
  openOnInputClick: true
  placeholder: string
  disabled?: boolean
}

interface PickerComboItem {
  readonly value: string
  readonly label: string
  readonly group?: string
}

function toComboItem(opt: PickerOption): PickerComboItem {
  if (opt.group !== undefined && opt.group !== null) {
    return { value: opt.value, label: opt.label, group: opt.group }
  }
  return { value: opt.value, label: opt.label }
}

function findLabel(options: ReadonlyArray<PickerOption>, value: string | null): string {
  if (!value) return ''
  const found = options.find(opt => opt.value === value)
  return found ? found.label : value
}

function filterOptions(
  options: ReadonlyArray<PickerOption>,
  query: string,
  currentLabel: string,
): ReadonlyArray<PickerOption> {
  const needle = query.trim().toLowerCase()
  if (needle === '' || query === currentLabel) return options
  return options.filter(
    opt =>
      opt.value.toLowerCase() === needle ||
      opt.label.toLowerCase().includes(needle) ||
      (opt.hint !== undefined && opt.hint !== null && opt.hint.toLowerCase().includes(needle)) ||
      (opt.group !== undefined && opt.group !== null && opt.group.toLowerCase().includes(needle)),
  )
}

export const Picker = Html.component({
  name: 'Picker',
  props: Schema.Struct({
    id: Schema.optional(Schema.String),
    items: Schema.Array(PickerOption),
    value: Schema.NullOr(Schema.String),
    placeholder: Schema.optional(Schema.String),
    ariaLabel: Schema.optional(Schema.String),
    ariaLabelledby: Schema.optional(Schema.String),
    disabled: Schema.optional(Schema.Boolean),
    emptyText: Schema.optional(Schema.String),
    limit: Schema.optional(Schema.Finite),
    /** A pattern for values that may be picked although no option has them. */
    freeform: Schema.optional(Schema.String),
    className: Schema.optional(Schema.String),
    triggerClassName: Schema.optional(Schema.String),
  }),
  model: Schema.Struct({
    open: Schema.Boolean,
    inputValue: Schema.String,
    syncedValue: Schema.NullOr(Schema.String),
  }),
  message: PickerMessage,
  events: PickerEvents,
}).make({
  init: $ => ({
    open: false,
    inputValue: findLabel($.props.items, $.props.value),
    syncedValue: $.props.value,
  }),
  update: {
    Opened: $ =>
      $.evolve({
        open: true,
        inputValue:
          $.model.syncedValue !== $.props.value
            ? findLabel($.props.items, $.props.value)
            : $.model.inputValue,
        syncedValue: $.props.value,
      }),
    Closed: $ =>
      $.evolve({
        open: false,
        inputValue: findLabel($.props.items, $.props.value),
        syncedValue: $.props.value,
      }),
    ChangedInput: ($, { inputValue }) => $.evolve({ inputValue, syncedValue: $.props.value }),
    Picked: ($, { value }) =>
      $.evolve({
        open: false,
        inputValue: findLabel($.props.items, value),
        syncedValue: value,
      }).emit(PickerEvents.Changed({ value })),
  },
  view: (h, model) => {
    const currentLabel = findLabel(h.props.items, h.props.value)
    const displayInput =
      !model.open && model.syncedValue !== h.props.value ? currentLabel : model.inputValue

    const allItems = h.props.items.map(toComboItem)

    const found = filterOptions(h.props.items, displayInput, currentLabel)
    const typed = displayInput.trim()
    const isNew =
      h.props.freeform !== undefined &&
      new RegExp(h.props.freeform).test(typed) &&
      !h.props.items.some(opt => opt.value === typed)
    const matched = isNew ? [...found, { value: typed, label: typed }] : found
    const sliced = h.props.limit !== undefined ? matched.slice(0, h.props.limit) : matched
    const filteredItems = sliced.map(toComboItem)

    const hintByValue = new Map<string, string | null>(
      h.props.items.map(opt => [opt.value, opt.hint ?? null]),
    )
    const distinctGroups = new Set(
      filteredItems.map(item => item.group).filter((g): g is string => g !== undefined),
    )

    const comboProps: PickerComboProps = {
      open: model.open,
      value: h.props.value || null,
      inputValue: displayInput,
      items: isNew ? [...allItems, { value: typed, label: typed }] : allItems,
      filteredItems,
      filter: 'none',
      openOnInputClick: true,
      placeholder: h.props.placeholder ?? 'Select…',
    }
    if (h.props.id !== undefined) comboProps.id = h.props.id
    if (h.props.disabled !== undefined) comboProps.disabled = h.props.disabled

    return Combobox(h, {
      props: comboProps,
      onEmit: {
        RequestedOpen: () => PickerMessage.Opened(),
        RequestedClose: () => PickerMessage.Closed(),
        RequestedInputValue: ({ inputValue }) => PickerMessage.ChangedInput({ inputValue }),
        Picked: ({ value }) =>
          Predicate.isString(value) ? PickerMessage.Picked({ value }) : undefined,
        Highlighted: () => undefined,
        Settled: () => undefined,
      },
      view: combo =>
        h.div.class(cn('relative w-full min-w-0', h.props.className)).children(
          combo
            .inputGroup(h.div)
            .class('relative flex w-full items-center')
            .children(
              combo
                .input(
                  h.input.attrs({
                    type: 'text',
                    'aria-label': h.props.ariaLabel,
                    'aria-labelledby': h.props.ariaLabelledby,
                  }),
                )
                .class(cn(inputClass(), 'pr-8', h.props.triggerClassName)),
              combo
                .trigger(h.button.attrs({ type: 'button', 'aria-label': 'Toggle options' }))
                .class(
                  'absolute right-1 grid size-7 place-items-center rounded-md text-muted-foreground hover:text-foreground',
                )
                .children(ChevronDownIcon(h, { className: 'size-3.5', strokeWidth: 1.75 })),
            ),
          combo
            .positioner(h.div)
            .class(topLayerResetClass)
            .children(
              combo
                .popup(h.div)
                .class(selectPopupClass)
                .children(
                  combo
                    .empty(h.div)
                    .class(
                      cn(
                        'text-center text-xs text-muted-foreground',
                        // The element stays in place for screen readers, so only its text may take space.
                        filteredItems.length === 0 && 'py-4',
                      ),
                    )
                    .children(h.props.emptyText ?? 'No matches'),
                  combo.list(h.div).children(
                    distinctGroups.size >= 2
                      ? combo.groups.map(group =>
                          combo
                            .group({
                              element: h.div.key(group.key ?? '_ungrouped'),
                              group: group.key ?? '',
                            })
                            .children(
                              group.key !== undefined
                                ? combo
                                    .groupLabel({ element: h.div, group: group.key })
                                    .class(
                                      'px-2.5 pt-2 pb-1 text-[11px] font-medium text-muted-foreground',
                                    )
                                    .children(group.key)
                                : null,
                              group.items.map(item => {
                                const hint = hintByValue.get(item.value) ?? null
                                return combo
                                  .item({ element: h.div.key(item.value), value: item.value })
                                  .class(selectItemClass)
                                  .children(
                                    h.span.class('min-w-0 flex-1 truncate').children(item.label),
                                    hint !== null
                                      ? h.span
                                          .class(
                                            'ml-auto max-w-[45%] shrink-0 truncate pl-2 text-xs text-muted-foreground',
                                          )
                                          .children(hint)
                                      : null,
                                    combo
                                      .itemIndicator({ element: h.span, value: item.value })
                                      ?.class('shrink-0 text-foreground')
                                      .children(
                                        CheckIcon(h, { className: 'size-3.5', strokeWidth: 2 }),
                                      ) ?? null,
                                  )
                              }),
                            ),
                        )
                      : combo.items.map(item => {
                          const hint = hintByValue.get(item.value) ?? null
                          return combo
                            .item({ element: h.div.key(item.value), value: item.value })
                            .class(selectItemClass)
                            .children(
                              h.span.class('min-w-0 flex-1 truncate').children(item.label),
                              hint !== null
                                ? h.span
                                    .class(
                                      'ml-auto max-w-[45%] shrink-0 truncate pl-2 text-xs text-muted-foreground',
                                    )
                                    .children(hint)
                                : null,
                              combo
                                .itemIndicator({ element: h.span, value: item.value })
                                ?.class('shrink-0 text-foreground')
                                .children(
                                  CheckIcon(h, { className: 'size-3.5', strokeWidth: 2 }),
                                ) ?? null,
                            )
                        }),
                  ),
                ),
            ),
        ),
    })
  },
})
