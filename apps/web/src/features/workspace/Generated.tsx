import { builtins } from '@blob-1/contracts'
import { useAtomRefresh, useAtomSet, useAtomValue } from '@effect/atom-react'
import { createLibrary, defineComponent } from '@openuidev/react-lang'
import { ArrowUpRight } from 'lucide-react'
import { fields } from './Fields'
import { SurfaceData } from './SurfaceData'
import { z } from 'zod'
import { PageError } from '~/components/layout/Page'
import { Button } from '~/components/ui/button'
import { matchCached, useChangeRefresh } from '~/lib/useBackgroundRefresh'
import { generatedAtom, draftAtom, useWorkspace } from './workspaceState'

const text = defineComponent({
  name: 'Text',
  description: 'Plain text',
  props: z.object({ text: z.string() }),
  component: function Text({ props }) {
    return <p className="whitespace-pre-wrap text-sm leading-relaxed">{props.text}</p>
  },
})
const metric = defineComponent({
  name: 'Metric',
  description: 'Label and value',
  props: z.object({ label: z.string(), value: z.string() }),
  component: function Metric({ props }) {
    return (
      <div className="flex items-baseline justify-between gap-3 border-b pb-3">
        <span className="text-muted-foreground">{props.label}</span>
        <strong className="text-xl tracking-tight tabular-nums">{props.value}</strong>
      </div>
    )
  },
})
const bars = defineComponent({
  name: 'Bars',
  description: 'Horizontal bar chart',
  props: z.object({ labels: z.array(z.string()), values: z.array(z.number().nonnegative()) }),
  component: function Bars({ props }) {
    const max = props.values.reduce((a, b) => Math.max(a, b), 1)
    return (
      <div className="space-y-3">
        {props.labels.map((label, i) => {
          const value = props.values[i] ?? 0
          return (
            <div
              key={label}
              className="grid grid-cols-[minmax(4rem,1fr)_2fr_auto] items-center gap-3 text-xs"
            >
              <span>{label}</span>
              <span className="h-2 rounded bg-muted">
                <span
                  className="block h-full rounded bg-indigo-500"
                  style={{ width: (value / max) * 100 + '%' }}
                />
              </span>
              <span className="font-mono">{value.toLocaleString()}</span>
            </div>
          )
        })}
      </div>
    )
  },
})
const table = defineComponent({
  name: 'Table',
  description: 'A data table',
  props: z.object({ headers: z.array(z.string()), rows: z.array(z.array(z.string())) }),
  component: function Table({ props }) {
    return (
      <div className="overflow-auto">
        <table className="w-full text-left text-sm">
          <thead>
            <tr>
              {props.headers.map(h => (
                <th className="border-b p-2 text-xs text-muted-foreground" key={h}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {props.rows.map(row => (
              <tr key={row.join('|')}>
                {row.map((v, j) => (
                  <td key={props.headers[j] ?? v} className="border-b p-2">
                    {v}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )
  },
})
const open = defineComponent({
  name: 'Open',
  description: 'Open a built-in panel',
  props: z.object({ label: z.string(), component: z.enum(builtins) }),
  component: function Open({ props }) {
    const workspace = useWorkspace()
    return (
      <Button variant="outline" onClick={() => workspace.open({ component: props.component })}>
        {props.label}
        <ArrowUpRight />
      </Button>
    )
  },
})
const reply = defineComponent({
  name: 'Reply',
  description: 'Suggest a chat reply',
  props: z.object({ text: z.string() }),
  component: function Reply({ props }) {
    const suggest = useAtomSet(draftAtom)
    return (
      <Button
        variant="outline"
        className="h-auto max-w-full py-2 whitespace-normal text-left md:h-auto"
        onClick={() => {
          suggest(old => (old ? old + ' ' + props.text : props.text))
          document.querySelector<HTMLTextAreaElement>('.composer textarea')?.focus()
        }}
      >
        {props.text}
      </Button>
    )
  },
})
const flex = defineComponent({
  name: 'Flex',
  description: 'Flexible row or column',
  props: z.object({
    items: z.array(z.unknown()),
    direction: z.enum(['row', 'column', 'row-reverse', 'column-reverse']).optional(),
    gap: z.number().nonnegative().optional(),
    wrap: z.boolean().optional(),
    align: z.enum(['start', 'center', 'end', 'stretch', 'baseline']).optional(),
    justify: z
      .enum(['start', 'center', 'end', 'space-between', 'space-around', 'space-evenly'])
      .optional(),
  }),
  component: function Flex({ props, renderNode }) {
    return (
      <div
        className="flex min-w-0 max-w-full [&>*]:min-w-0"
        style={{
          flexDirection: props.direction ?? 'row',
          gap: props.gap ?? 12,
          flexWrap: props.wrap ? 'wrap' : 'nowrap',
          alignItems: props.align,
          justifyContent: props.justify,
        }}
      >
        {renderNode(props.items)}
      </div>
    )
  },
})
const stack = defineComponent({
  name: 'Stack',
  description: 'Vertical layout',
  props: z.object({
    items: z.array(z.unknown()),
  }),
  component: function Stack({ props, renderNode }) {
    return (
      <div className="flex flex-col items-start gap-4 break-words [&>div]:w-full">
        {renderNode(props.items)}
      </div>
    )
  },
})
export const library = createLibrary({
  root: 'Stack',
  components: [stack, flex, text, metric, bars, table, open, reply, ...fields],
})
interface GeneratedProps {
  readonly id: number
}
export function Generated({ id }: GeneratedProps) {
  const atom = generatedAtom(id)
  const result = useAtomValue(atom)
  const retry = useAtomRefresh(atom)
  useChangeRefresh('surface:' + id, retry)
  return matchCached(result, {
    onInitial: () => <span>Loading…</span>,
    onFailure: e => <PageError cause={e.cause} onRetry={retry} />,
    onSuccess: ({ content, storage }) => (
      <SurfaceData key={content} id={id} content={content} storage={storage} library={library} />
    ),
  })
}
