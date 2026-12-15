import {
  action,
  defineComponent,
  reactive,
  useStateField,
  useTriggerAction,
} from '@openuidev/react-lang'
import { Predicate } from 'effect'
import { useId, useState } from 'react'
import { z } from 'zod'
import { Picker } from '~/components/Picker'
import { Button } from '~/components/ui/button'
import { Input } from '~/components/ui/input'
import { Label } from '~/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '~/components/ui/select'

const label = z.string()
const required = z.boolean().optional()
const text = defineComponent({
  name: 'Input',
  description: 'Text input',
  props: z.object({ label, value: reactive(z.string()), required }),
  component: function TextField({ props }) {
    const field = useStateField(props.label, props.value)
    const id = useId()
    return (
      <div className="grid min-w-0 gap-1.5">
        <Label htmlFor={id}>{props.label}</Label>
        <Input
          id={id}
          value={field.value ?? ''}
          required={props.required}
          onChange={e => field.setValue(e.target.value)}
        />
      </div>
    )
  },
})
const number = defineComponent({
  name: 'NumberInput',
  description: 'Numeric input',
  props: z.object({ label, value: reactive(z.number().nullable()), required }),
  component: function NumericField({ props }) {
    const field = useStateField(props.label, props.value)
    const id = useId()
    return (
      <div className="grid min-w-0 gap-1.5">
        <Label htmlFor={id}>{props.label}</Label>
        <Input
          id={id}
          type="number"
          step="any"
          value={field.value ?? ''}
          required={props.required}
          onChange={e => field.setValue(e.target.value === '' ? null : e.target.valueAsNumber)}
        />
      </div>
    )
  },
})
const checkbox = defineComponent({
  name: 'Checkbox',
  description: 'Boolean field',
  props: z.object({ label, value: reactive(z.boolean()), required }),
  component: function Checkbox({ props }) {
    const field = useStateField(props.label, props.value)
    return (
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          className="size-4 accent-primary"
          checked={field.value ?? false}
          required={props.required}
          onChange={e => field.setValue(e.target.checked)}
        />
        {props.label}
      </label>
    )
  },
})
const choice = () =>
  z.object({
    label,
    options: z.array(z.union([z.string(), z.object({ value: z.string(), label })])),
    value: reactive(z.string()),
    required,
  })
function useChoice(props: z.infer<ReturnType<typeof choice>>) {
  const id = useId()
  const field = useStateField(props.label, props.value)
  const options = props.options.map(o =>
    Predicate.isString(o)
      ? { value: o, label: o, hint: null }
      : { value: o.value, label: o.label, hint: null },
  )
  return { id, field, options }
}
const select = defineComponent({
  name: 'Select',
  description: 'Single choice',
  props: choice(),
  component: function Choice({ props }) {
    const { id, field, options } = useChoice(props)
    return (
      <div className="grid min-w-0 gap-1.5">
        <Label htmlFor={id}>{props.label}</Label>
        <Select
          items={options}
          required={props.required}
          value={field.value || null}
          onValueChange={v => field.setValue(v ?? '')}
        >
          <SelectTrigger className="w-full" id={id}>
            <SelectValue placeholder="Select…" />
          </SelectTrigger>
          <SelectContent>
            {options.map(o => (
              <SelectItem key={o.value} value={o.value}>
                {o.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    )
  },
})
const combobox = defineComponent({
  name: 'Combobox',
  description: 'Searchable single choice',
  props: choice(),
  component: function SearchableChoice({ props }) {
    const { id, field, options } = useChoice(props)
    return (
      <div className="grid min-w-0 gap-1.5">
        <Label htmlFor={id}>{props.label}</Label>
        <Picker
          id={id}
          value={field.value ?? ''}
          options={options}
          placeholder="Search…"
          onChange={field.setValue}
          clearOnEdit
          required={props.required ?? false}
        />
      </div>
    )
  },
})
const submitProps = { label, action: action() }
const submit = z.object(submitProps)
function useAction(props: z.infer<typeof submit>) {
  const trigger = useTriggerAction()
  const [busy, setBusy] = useState(false)
  const run = async () => {
    if (busy) return
    setBusy(true)
    try {
      await trigger(props.label, undefined, { ...props.action, params: {} })
    } finally {
      setBusy(false)
    }
  }
  return { busy, run }
}
const button = defineComponent({
  name: 'Button',
  description: 'Run an action',
  props: submit,
  component: function ActionButton({ props }) {
    const { busy, run } = useAction(props)
    return (
      <Button type="button" disabled={busy} onClick={run}>
        {props.label}
      </Button>
    )
  },
})
const form = defineComponent({
  name: 'Form',
  description: 'Fields with a submit action',
  props: z.object({ items: z.array(z.unknown()), ...submitProps }),
  component: function Form({ props, renderNode }) {
    const { busy, run } = useAction(props)
    return (
      <form
        className="flex w-full min-w-0 flex-col gap-4"
        onSubmit={e => {
          e.preventDefault()
          void run()
        }}
      >
        {renderNode(props.items)}
        <Button type="submit" className="self-start" disabled={busy}>
          {props.label}
        </Button>
      </form>
    )
  },
})
export const fields = [text, number, checkbox, select, combobox, form, button]
