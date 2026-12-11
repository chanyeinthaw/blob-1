import { BunServices } from '@effect/platform-bun'
import { Effect, FileSystem, Schema } from 'effect'

import type { Tool, ToolContext } from '../toolkit/Tool.ts'
import { ToolError } from '../toolkit/Tool.ts'
import { decodeToolArguments, invalid, ioError, resolveExisting } from './internal.ts'

const ReplacementInput = Schema.Struct({
  oldText: Schema.String,
  newText: Schema.String,
})

const EditInput = Schema.Struct({
  path: Schema.String,
  edits: Schema.Array(ReplacementInput),
})

interface EditMatch {
  readonly start: number
  readonly end: number
  readonly index: number
  readonly newText: string
}

const toLf = (text: string) => text.replaceAll('\r\n', '\n').replaceAll('\r', '\n')

const fuzzy = (text: string) =>
  text
    .split('\n')
    .map(line =>
      line
        .trimEnd()
        .replace(/[\u2018-\u201b]/g, "'")
        .replace(/[\u201c-\u201f]/g, '"')
        .replace(/[\u2010-\u2015\u2212]/g, '-')
        .replace(/[\u00a0\u2002-\u200a\u202f\u205f\u3000]/g, ' '),
    )
    .join('\n')

const matchIndices = (text: string, needle: string) => {
  const indices: Array<number> = []
  let from = 0
  for (;;) {
    const index = text.indexOf(needle, from)
    if (index === -1) return indices
    indices.push(index)
    from = index + 1
  }
}

const splice = (text: string, matches: ReadonlyArray<EditMatch>) => {
  let updated = text
  for (const found of matches.toReversed()) {
    updated = updated.slice(0, found.start) + found.newText + updated.slice(found.end)
  }
  return updated
}

const spliceLines = (original: string, base: string, matches: ReadonlyArray<EditMatch>) => {
  const lineStarts = [0]
  let newline = base.indexOf('\n')
  while (newline !== -1) {
    lineStarts.push(newline + 1)
    newline = base.indexOf('\n', newline + 1)
  }

  const lineOf = (offset: number) => {
    let low = 0
    let high = lineStarts.length
    while (low < high) {
      const middle = Math.floor((low + high) / 2)
      if ((lineStarts[middle] ?? 0) <= offset) {
        low = middle + 1
      } else {
        high = middle
      }
    }
    return low - 1
  }
  const lineEnd = (line: number) => {
    const next = lineStarts[line + 1]
    return next === undefined ? base.length : next - 1
  }

  const groups: Array<{ first: number; last: number; members: Array<EditMatch> }> = []
  for (const found of matches) {
    const first = lineOf(found.start)
    const last = lineOf(found.end)
    const group = groups.at(-1)
    if (group !== undefined && group.last >= first) {
      group.last = Math.max(group.last, last)
      group.members.push(found)
    } else {
      groups.push({ first, last, members: [found] })
    }
  }

  const lines = original.split('\n')
  for (const group of groups.toReversed()) {
    const blockStart = lineStarts[group.first] ?? 0
    let block = base.slice(blockStart, lineEnd(group.last))
    for (const found of group.members.toReversed()) {
      block =
        block.slice(0, found.start - blockStart) +
        found.newText +
        block.slice(found.end - blockStart)
    }
    lines.splice(group.first, group.last - group.first + 1, ...block.split('\n'))
  }
  return lines.join('\n')
}

interface NormalizedReplacement {
  readonly oldText: string
  readonly newText: string
}

const editError = (message: string) => ({ type: 'error' as const, message })

const emptyEditError = (
  edits: ReadonlyArray<NormalizedReplacement>,
  multi: boolean,
  path: string,
) => {
  for (const [index, edit] of edits.entries()) {
    if (edit.oldText !== '') continue
    return multi
      ? `edits[${index}].oldText must not be empty in ${path}.`
      : `oldText must not be empty in ${path}.`
  }
  return undefined
}

const findMatches = (
  base: string,
  edits: ReadonlyArray<NormalizedReplacement>,
  exact: boolean,
  multi: boolean,
  path: string,
) => {
  const matches: Array<EditMatch> = []
  for (const [index, edit] of edits.entries()) {
    const needle = exact ? edit.oldText : fuzzy(edit.oldText)
    const hits = needle === '' ? [] : matchIndices(base, needle)
    const start = hits[0]
    if (start === undefined) {
      return {
        type: 'error' as const,
        message: multi
          ? `Could not find edits[${index}] in ${path}. The oldText must match exactly including all whitespace and newlines.`
          : `Could not find the exact text in ${path}. The old text must match exactly including all whitespace and newlines.`,
      }
    }
    if (hits.length > 1) {
      return {
        type: 'error' as const,
        message: multi
          ? `Found ${hits.length} occurrences of edits[${index}] in ${path}. Each oldText must be unique. Please provide more context to make it unique.`
          : `Found ${hits.length} occurrences of the text in ${path}. The text must be unique. Please provide more context to make it unique.`,
      }
    }
    matches.push({ start, end: start + needle.length, index, newText: edit.newText })
  }
  return { type: 'ok' as const, matches }
}

const overlapError = (matches: ReadonlyArray<EditMatch>, path: string) => {
  for (const [index, found] of matches.entries()) {
    const next = matches[index + 1]
    if (next !== undefined && found.end > next.start) {
      return `edits[${found.index}] and edits[${next.index}] overlap in ${path}. Merge them into one edit or target disjoint regions.`
    }
  }
  return undefined
}

const applyEdits = (
  content: string,
  edits: ReadonlyArray<typeof ReplacementInput.Type>,
  path: string,
) => {
  const multi = edits.length > 1
  const normalized = edits.map(edit => ({
    oldText: toLf(edit.oldText),
    newText: toLf(edit.newText),
  }))

  const emptyError = emptyEditError(normalized, multi, path)
  if (emptyError !== undefined) return editError(emptyError)

  const exact = normalized.every(edit => content.includes(edit.oldText))
  const base = exact ? content : fuzzy(content)
  const found = findMatches(base, normalized, exact, multi, path)
  if (found.type === 'error') return editError(found.message)

  const matches = found.matches.toSorted((left, right) => left.start - right.start)
  const overlap = overlapError(matches, path)
  if (overlap !== undefined) return editError(overlap)

  const updated = exact ? splice(base, matches) : spliceLines(content, base, matches)
  if (updated === content) {
    return editError(
      multi
        ? `No changes made to ${path}. The replacements produced identical content.`
        : `No changes made to ${path}. The replacement produced identical content. This might indicate an issue with special characters or the text not existing as expected.`,
    )
  }
  return { type: 'ok' as const, updated }
}

const run = Effect.fn('Workspace.edit.run')(function* (args: string, context: ToolContext) {
  const input = yield* decodeToolArguments('edit', EditInput, args)
  if (input.edits.length === 0) {
    return yield* invalid(
      'Edit tool input is invalid. edits must contain at least one replacement.',
    )
  }
  const resolved = yield* resolveExisting(context.workspace, input.path)
  const fs = yield* FileSystem.FileSystem
  const rawBytes = yield* fs.readFile(resolved).pipe(Effect.mapError(ioError))
  const raw = yield* Effect.try({
    try: () => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(rawBytes),
    catch: () => new ToolError({ message: 'stream did not contain valid UTF-8' }),
  })

  const bom = raw.startsWith('\ufeff') ? '\ufeff' : ''
  const withoutBom = bom === '' ? raw : raw.slice(1)
  const firstNewline = withoutBom.indexOf('\n')
  const crlf = firstNewline !== -1 && withoutBom.slice(0, firstNewline).endsWith('\r')
  const content = toLf(withoutBom)

  const applied = applyEdits(content, input.edits, input.path)
  if (applied.type === 'error') {
    return yield* invalid(applied.message)
  }
  const updated = crlf ? applied.updated.replaceAll('\n', '\r\n') : applied.updated
  yield* fs.writeFileString(resolved, `${bom}${updated}`).pipe(Effect.mapError(ioError))
  return { content: `Successfully replaced ${input.edits.length} block(s) in ${input.path}.` }
}, Effect.provide(BunServices.layer))

export const editTool: Tool = {
  spec: {
    name: 'edit',
    description:
      'Edit a single file using exact text replacement. Every edits[].oldText must match a unique, non-overlapping region of the original file. If two changes affect the same block or nearby lines, merge them into one edit instead of emitting overlapping edits. Do not include large unchanged regions just to connect distant changes.',
    inputSchema:
      '{"type":"object","required":["path","edits"],"properties":{"path":{"type":"string","description":"Path to the file to edit (relative or absolute)"},"edits":{"type":"array","description":"One or more targeted replacements. Each edit is matched against the original file, not incrementally. Do not include overlapping or nested edits. If two changes touch the same block or nearby lines, merge them into one edit instead.","items":{"type":"object","required":["oldText","newText"],"properties":{"oldText":{"type":"string","description":"Exact text for one targeted replacement. It must be unique in the original file and must not overlap with any other edits[].oldText in the same call."},"newText":{"type":"string","description":"Replacement text for this targeted edit."}}}}}}',
  },
  scopes: ['task'],
  run,
}
