import { escape } from '../shared/encoding.ts'

export interface Part {
  l: number
  i: number
}
export interface View {
  parts: readonly Part[]
  batch: boolean
}
type Nodes = Map<string, string>
export const start = (part: Part) => part.i * 2 ** part.l
export const end = (part: Part) => (part.i + 1) * 2 ** part.l
export const context = (p: Part) => (p.l === 0 ? p.i : end(p))
export const order = (a: Part, b: Part) => context(a) - context(b) || b.l - a.l || a.i - b.i
export const ref = (p: Part) => `${start(p)}+${2 ** p.l}`
export const children = ({ l, i }: Part) =>
  [
    { l: l - 1, i: i * 2 },
    { l: l - 1, i: i * 2 + 1 },
  ] as const
export const flat = (s: string) =>
  s.replace(/\p{White_Space}+/gu, w => (w.includes('\n') ? ' ' : w))
export const redact = (s: string) =>
  s
    .replace(/(\/hooks\/cb\/)[\w-]+/g, '$1<redacted>')
    .replace(/(?<![\w-])(?:cbk|sec)_[\w-]{43}(?![\w-])/g, '<redacted>')
export const clipTool = (s: string) => {
  const chars = Array.from(s)
  if (chars.length <= 30000) return s
  return `${chars.slice(0, 15000).join('')}\n[... ${chars.length - 29936} characters cut ...]\n${chars.slice(-14936).join('')}`
}
export function pages(text: string) {
  const chars = Array.from(redact(text))
  const result: string[] = []
  let offset = 0
  do {
    const chunk = chars.slice(offset, offset + 30000)
    const newline = chunk.lastIndexOf('\n')
    const size = offset + chunk.length < chars.length && newline >= 0 ? newline + 1 : chunk.length
    result.push(chunk.slice(0, size).join(''))
    offset += size
  } while (offset < chars.length)
  return result
}
export function render(view: View, nodes: Nodes, before = Infinity) {
  const lines: string[] = []
  for (const p of view.parts) {
    if (end(p) > before) break
    const value = nodes.get(ref(p))
    if (value !== undefined) lines.push(ref(p) + '|' + escape(flat(value)))
    else if (before !== Infinity) break
  }
  return '<chat>\n' + lines.join('\n') + '\n</chat>'
}
const isPending = (next: boolean, view: View) => next && view.batch
const viewEnd = (parts: readonly Part[]) => {
  const last = parts.at(-1)
  return last ? end(last) : 0
}
function bestPair(parts: Part[], nodes: Nodes, until: number) {
  let best = 0
  let selected = -1
  for (const [index, p] of parts.entries()) {
    const right = parts[index + 1]
    if (p.i % 2 || p.l >= 63 || right?.l !== p.l || right.i !== p.i + 1) continue
    if (!nodes.has(ref({ l: p.l + 1, i: p.i / 2 }))) continue
    const score = (until + 1 - start(p)) / 2 ** p.l
    if (score > best) {
      best = score
      selected = index
    }
  }
  return selected
}
export function refit(view: View, nodes: Nodes, until: number, high: number, next: boolean) {
  const grown = view.parts.filter(p => end(p) <= until)
  for (let i = viewEnd(grown); i < until; i++) grown.push({ l: 0, i })
  const size = (p: Part) => Buffer.byteLength(nodes.get(ref(p)) ?? '')
  const original = grown.reduce((total, p) => total + size(p), 0)
  if (original <= high && !isPending(next, view)) return { parts: grown, batch: view.batch }
  const half = Math.floor(high / 2)
  const parts = grown.slice()
  let current = original
  while (current > half) {
    const index = bestPair(parts, nodes, until)
    const left = parts[index],
      right = parts[index + 1]
    if (!left || !right) break
    const parent = { l: left.l + 1, i: left.i / 2 }
    current += size(parent) - size(left) - size(right)
    parts.splice(index, 2, parent)
  }
  const apply = next || current <= Math.max(half, original - high)
  return { parts: apply ? parts : grown, batch: (apply ? current : original) > half }
}
