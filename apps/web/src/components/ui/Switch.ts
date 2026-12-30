import { Schema } from 'effect'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { Switch as KitSwitch } from 'effect/ui/kit'

import { cn } from '~/lib/utils'

const SwitchMessage = UiSchema.TaggedEnum({
  Toggled: { checked: Schema.Boolean },
})

export const SwitchEvents = UiSchema.TaggedEnum({
  CheckedChanged: { checked: Schema.Boolean },
})

export const Switch = Html.component({
  name: 'Switch',
  props: Schema.Struct({
    checked: Schema.Boolean,
    disabled: Schema.optional(Schema.Boolean),
    ariaLabel: Schema.optional(Schema.String),
    ariaLabelledby: Schema.optional(Schema.String),
    id: Schema.optional(Schema.String),
    size: Schema.optional(Schema.Literals(['sm', 'default'])),
    className: Schema.optional(Schema.String),
  }),
  model: Schema.Null,
  message: SwitchMessage,
  events: SwitchEvents,
}).make({
  init: () => null,
  update: {
    Toggled: ($, { checked }) => $.emit(SwitchEvents.CheckedChanged({ checked })),
  },
  view: h => {
    const size = h.props.size ?? 'default'
    return KitSwitch(h, {
      props: {
        checked: h.props.checked,
        ...(h.props.disabled !== undefined ? { disabled: h.props.disabled } : {}),
      },
      onToggle: ({ checked }) => SwitchMessage.Toggled({ checked }),
      view: parts =>
        parts
          .root(
            h.button.attrs({
              'data-size': size,
              ...(h.props.ariaLabel !== undefined ? { 'aria-label': h.props.ariaLabel } : {}),
              ...(h.props.ariaLabelledby !== undefined
                ? { 'aria-labelledby': h.props.ariaLabelledby }
                : {}),
              ...(h.props.id !== undefined ? { id: h.props.id } : {}),
            }),
          )
          .class(
            cn(
              'peer group/switch relative inline-flex shrink-0 items-center rounded-full border-2 border-transparent transition-colors outline-none after:absolute after:-inset-x-1.5 after:-inset-y-2.5 focus-visible:ring-2 focus-visible:ring-ring/40 aria-invalid:border-destructive data-[size=default]:h-[30px] data-[size=default]:w-[50px] md:data-[size=default]:h-[18px] md:data-[size=default]:w-[30px] data-[size=sm]:h-[15px] data-[size=sm]:w-[25px] data-checked:bg-primary data-unchecked:bg-[#d2d2d5] data-disabled:cursor-not-allowed data-disabled:opacity-50',
              h.props.className,
            ),
          )
          .children(
            parts
              .thumb(h.span)
              .class(
                'pointer-events-none block rounded-full bg-card shadow-[0_1px_2px_rgba(0,0,0,0.16)] ring-0 transition-transform group-data-[size=default]/switch:size-[26px] md:group-data-[size=default]/switch:size-[14px] group-data-[size=sm]/switch:size-[11px] group-data-[size=default]/switch:data-checked:translate-x-[20px] md:group-data-[size=default]/switch:data-checked:translate-x-[12px] group-data-[size=sm]/switch:data-checked:translate-x-[10px] group-data-[size=default]/switch:data-unchecked:translate-x-0 group-data-[size=sm]/switch:data-unchecked:translate-x-0',
              ),
          ),
    })
  },
})
