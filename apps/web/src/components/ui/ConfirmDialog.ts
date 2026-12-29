import { Schema } from 'effect'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { AlertDialog, Tooltip, TooltipSide } from 'effect/ui/kit'

import {
  Link2Icon,
  LogOutIcon,
  RefreshCwIcon,
  Trash2Icon,
  Undo2Icon,
  type IconRenderer,
} from '~/components/icons'

import {
  type ButtonSize,
  type ButtonVariant,
  buttonClass,
  dialogBackdropClass,
  dialogPopupClass,
  dialogViewportClass,
  tooltipPopupClass,
  topLayerResetClass,
} from './styles'

const ConfirmIconName = Schema.Literals([
  'link-2',
  'trash',
  'trash-2',
  'undo',
  'logout',
  'refresh',
  'none',
])
export type ConfirmIconName = typeof ConfirmIconName.Type

function renderConfirmIcon(name: ConfirmIconName): IconRenderer | null {
  switch (name) {
    case 'link-2':
      return Link2Icon
    case 'trash':
    case 'trash-2':
      return Trash2Icon
    case 'undo':
      return Undo2Icon
    case 'logout':
      return LogOutIcon
    case 'refresh':
      return RefreshCwIcon
    case 'none':
      return null
  }
}

const ConfirmMessage = UiSchema.TaggedEnum({
  Opened: {},
  Closed: {},
  Confirmed: { other: Schema.Boolean },
  TipOpened: {},
  TipClosed: {},
})

export const ConfirmEvents = UiSchema.TaggedEnum({
  /** `other` when it was the button of `otherLabel`. */
  Confirmed: { other: Schema.Boolean },
})

const ButtonVariantSchema = Schema.Literals([
  'default',
  'outline',
  'secondary',
  'ghost',
  'destructive',
  'link',
])

const ButtonSizeSchema = Schema.Literals([
  'default',
  'xs',
  'sm',
  'lg',
  'icon',
  'icon-xs',
  'icon-sm',
  'icon-lg',
])

export const ConfirmDialog = Html.component({
  name: 'ConfirmDialog',
  props: Schema.Struct({
    title: Schema.String,
    detail: Schema.optional(Schema.String),
    confirmLabel: Schema.String,
    confirmVariant: Schema.optional(Schema.Literals(['destructive', 'default'])),
    /** A second way to go on. */
    otherLabel: Schema.optional(Schema.String),
    triggerLabel: Schema.optional(Schema.String),
    triggerAriaLabel: Schema.optional(Schema.String),
    triggerVariant: Schema.optional(ButtonVariantSchema),
    triggerSize: Schema.optional(ButtonSizeSchema),
    triggerClassName: Schema.optional(Schema.String),
    icon: Schema.optional(ConfirmIconName),
    iconClassName: Schema.optional(Schema.String),
    disabled: Schema.optional(Schema.Boolean),
    tooltip: Schema.optional(Schema.String),
    tooltipSide: Schema.optional(TooltipSide),
    tooltipSideOffset: Schema.optional(Schema.Finite),
  }),
  model: Schema.Struct({
    open: Schema.Boolean,
    tipOpen: Schema.Boolean,
  }),
  message: ConfirmMessage,
  events: ConfirmEvents,
}).make({
  init: () => ({ open: false, tipOpen: false }),
  update: {
    Opened: () => ({ open: true, tipOpen: false }),
    Closed: () => ({ open: false, tipOpen: false }),
    Confirmed: ($, { other }) =>
      $.set({ open: false, tipOpen: false }).emit(ConfirmEvents.Confirmed({ other })),
    TipOpened: $ => ($.model.open ? $.model : $.evolve({ tipOpen: true })),
    TipClosed: $ => $.evolve({ tipOpen: false }),
  },
  view: (h, model) => {
    const iconFn = renderConfirmIcon(h.props.icon ?? 'none')
    const triggerVariant: ButtonVariant = h.props.triggerVariant ?? 'ghost'
    const triggerSize: ButtonSize =
      h.props.triggerSize ?? (h.props.triggerLabel !== undefined ? 'default' : 'icon-xs')
    const confirmVariant: ButtonVariant = h.props.confirmVariant ?? 'destructive'

    return AlertDialog(h, {
      props: { open: model.open },
      onEmit: {
        RequestedOpen: () => ConfirmMessage.Opened(),
        RequestedClose: () => ConfirmMessage.Closed(),
        Settled: () => undefined,
      },
      view: dialog => {
        const baseBtn = dialog
          .trigger(
            h.button
              .attrs({
                type: 'button',
                ...(h.props.triggerAriaLabel !== undefined
                  ? { 'aria-label': h.props.triggerAriaLabel }
                  : {}),
              })
              .disabled(h.props.disabled === true),
          )
          .class(
            buttonClass({
              variant: triggerVariant,
              size: triggerSize,
              className: h.props.triggerClassName,
            }),
          )

        const triggerContent = [
          iconFn ? iconFn(h, { className: h.props.iconClassName, strokeWidth: 1.75 }) : null,
          h.props.triggerLabel ?? null,
        ]

        const triggerEl =
          h.props.tooltip !== undefined
            ? Tooltip(h, {
                props: {
                  open: model.tipOpen,
                  delay: 300,
                  side: h.props.tooltipSide ?? 'top',
                  sideOffset: h.props.tooltipSideOffset ?? 6,
                },
                onEmit: {
                  RequestedOpen: () => ConfirmMessage.TipOpened(),
                  RequestedClose: () => ConfirmMessage.TipClosed(),
                },
                view: tip =>
                  h.span
                    .class('inline-flex')
                    .children(
                      tip.trigger(baseBtn).children(triggerContent),
                      tip
                        .positioner(h.div)
                        .class(topLayerResetClass)
                        .children(
                          tip.popup(h.div).class(tooltipPopupClass).children(h.props.tooltip!),
                        ),
                    ),
              })
            : baseBtn.children(triggerContent)

        return h.span.class('inline-flex').children(
          triggerEl,
          dialog.portal(h.div)?.children(
            dialog.backdrop(h.div)?.class(dialogBackdropClass) ?? null,
            dialog
              .viewport(h.div)
              .class(dialogViewportClass)
              .children(
                dialog
                  .popup(h.div)
                  .class(dialogPopupClass)
                  .children(
                    h.div
                      .class('flex flex-col gap-1.5')
                      .children(
                        dialog
                          .title(h.h2)
                          .class('text-[16px] font-semibold text-foreground md:text-[15px]')
                          .children(h.props.title),
                        h.props.detail !== undefined
                          ? dialog
                              .description(h.p)
                              .class(
                                'break-words text-[13px] text-muted-foreground [overflow-wrap:anywhere]',
                              )
                              .children(h.props.detail)
                          : null,
                      ),
                    h.div.class('flex flex-col-reverse gap-2 sm:flex-row sm:justify-end').children(
                      dialog
                        .initialFocus(dialog.close(h.button.attrs({ type: 'button' })))
                        .class(buttonClass({ variant: 'outline' }))
                        .children('Cancel'),
                      h.props.otherLabel === undefined
                        ? null
                        : h.button
                            .attrs({ type: 'button' })
                            .class(buttonClass({ variant: 'outline' }))
                            .on('click', ConfirmMessage.Confirmed({ other: true }))
                            .children(h.props.otherLabel),
                      h.button
                        .attrs({ type: 'button' })
                        .class(buttonClass({ variant: confirmVariant }))
                        .on('click', ConfirmMessage.Confirmed({ other: false }))
                        .children(h.props.confirmLabel),
                    ),
                  ),
              ),
          ) ?? null,
        )
      },
    })
  },
})
