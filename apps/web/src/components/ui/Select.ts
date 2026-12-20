import { Schema } from 'effect'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { Select as KitSelect } from 'effect/ui/kit'

import { CheckIcon, ChevronDownIcon } from '~/components/icons'
import { cn } from '~/lib/utils'

import { selectItemClass, selectPopupClass, selectTriggerClass, topLayerResetClass } from './styles'

export const SelectOption = Schema.Struct({
  value: Schema.String,
  label: Schema.String,
  disabled: Schema.optional(Schema.Boolean),
})

export type SelectOption = typeof SelectOption.Type

const SelectMessage = UiSchema.TaggedEnum({
  Opened: {},
  Closed: {},
  Picked: { value: Schema.String },
})

export const SelectEvents = UiSchema.TaggedEnum({
  Changed: { value: Schema.String },
})

export const Select = Html.component({
  name: 'Select',
  props: Schema.Struct({
    id: Schema.optional(Schema.String),
    ariaLabel: Schema.optional(Schema.String),
    ariaLabelledby: Schema.optional(Schema.String),
    value: Schema.String,
    placeholder: Schema.optional(Schema.String),
    disabled: Schema.optional(Schema.Boolean),
    size: Schema.optional(Schema.Literals(['sm', 'default'])),
    triggerClassName: Schema.optional(Schema.String),
    items: Schema.Array(SelectOption),
  }),
  model: Schema.Struct({ open: Schema.Boolean }),
  message: SelectMessage,
  events: SelectEvents,
}).make({
  init: () => ({ open: false }),
  update: {
    Opened: () => ({ open: true }),
    Closed: () => ({ open: false }),
    Picked: ($, { value }) => $.set({ open: false }).emit(SelectEvents.Changed({ value })),
  },
  view: (h, model) =>
    KitSelect(h, {
      props: {
        open: model.open,
        value: h.props.value,
        items: h.props.items,
        ...(h.props.id !== undefined ? { id: h.props.id } : {}),
        ...(h.props.placeholder !== undefined ? { placeholder: h.props.placeholder } : {}),
        ...(h.props.disabled !== undefined ? { disabled: h.props.disabled } : {}),
      },
      onEmit: {
        RequestedOpen: () => SelectMessage.Opened(),
        RequestedClose: () => SelectMessage.Closed(),
        Picked: ({ value }) =>
          typeof value === 'string' ? SelectMessage.Picked({ value }) : undefined,
        Settled: () => undefined,
      },
      view: select =>
        h.div.class('relative min-w-0').children(
          select
            .trigger(
              h.button.attrs({
                type: 'button',
                ...(h.props.ariaLabel !== undefined ? { 'aria-label': h.props.ariaLabel } : {}),
                ...(h.props.ariaLabelledby !== undefined
                  ? { 'aria-labelledby': h.props.ariaLabelledby }
                  : {}),
              }),
            )
            .class(cn(selectTriggerClass, h.props.triggerClassName))
            .children(
              select.value(h.span).class('truncate'),
              select
                .icon(h.span)
                .class('ml-auto shrink-0 text-muted-foreground')
                .children(ChevronDownIcon(h, { className: 'size-3.5', strokeWidth: 1.75 })),
            ),
          select
            .positioner(h.div)
            .class(topLayerResetClass)
            .children(
              select
                .popup(h.div)
                .class(selectPopupClass)
                .children(
                  select.list(h.div).children(
                    h.props.items.map(item =>
                      select
                        .item({ element: h.div.key(item.value), value: item.value })
                        .class(selectItemClass)
                        .children(
                          select.itemText(h.div).class('truncate').children(item.label),
                          select
                            .itemIndicator({ element: h.span, value: item.value })
                            ?.class('shrink-0 text-foreground')
                            .children(CheckIcon(h, { className: 'size-3.5', strokeWidth: 2 })) ??
                            null,
                        ),
                    ),
                  ),
                ),
            ),
        ),
    }),
})

export const SelectControl = Select
