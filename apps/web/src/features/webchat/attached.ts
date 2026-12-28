import type { WebAttachment } from '@blob-1/contracts'
import { Schema } from 'effect'

/** A file of the message being written: one from this device, or one the server has already. */
export const Attached = Schema.Struct({
  key: Schema.String,
  name: Schema.String,
  size: Schema.Finite,
  file: Schema.NullOr(Schema.instanceOf(File)),
  /** The id on the server. */
  id: Schema.NullOr(Schema.String),
  /** How many bytes have arrived there. */
  at: Schema.Finite,
})
export type Attached = typeof Attached.Type

/** The `@words` at the cursor, and where it stands in the text. */
export const Mention = Schema.Struct({
  words: Schema.String,
  start: Schema.Int,
  end: Schema.Int,
})
export type Mention = typeof Mention.Type

function addAttached(
  current: ReadonlyArray<Attached>,
  incoming: ReadonlyArray<Attached>,
): ReadonlyArray<Attached> {
  const seen = new Set(current.map(item => item.key))
  const next = [...current]
  for (const item of incoming) {
    if (seen.has(item.key)) continue
    seen.add(item.key)
    next.push(item)
  }
  return next
}

/** Adds picked, pasted or dropped files to the message, without doubles. */
export const mergeFiles = (current: ReadonlyArray<Attached>, files: ReadonlyArray<File>) =>
  addAttached(
    current,
    files.map(file => ({
      key: [file.name, file.size, file.lastModified].join(':'),
      name: file.name,
      size: file.size,
      file,
      id: null,
      at: 0,
    })),
  )

/** Puts a mentioned file's name in the text and the file in the message. */
export const mentionFile = (
  draft: {
    readonly text: string
    readonly files: ReadonlyArray<Attached>
    readonly mention: Mention | null
  },
  file: Pick<WebAttachment, 'id' | 'name' | 'size'>,
) => {
  const { text, mention } = draft
  const before = mention === null ? text : text.slice(0, mention.start)
  const after = mention === null ? '' : text.slice(mention.end)
  return {
    text: `${before}@${file.name} ${after.trimStart()}`,
    mention: null,
    files: addAttached(draft.files, [
      { key: file.id, name: file.name, size: file.size, file: null, id: file.id, at: file.size },
    ]),
  }
}

export const uploadedTo = (files: ReadonlyArray<Attached>, key: string, at: number) =>
  files.map(item => (item.key === key ? { ...item, at } : item))

/** What is left in the composer once a message with these files was sent. */
export const afterSending = (
  draft: { readonly text: string; readonly files: ReadonlyArray<Attached> },
  sent: { readonly text: string; readonly keys: ReadonlyArray<string> },
) => ({
  files: draft.files.filter(item => !sent.keys.includes(item.key)),
  text: sent.keys.length > 0 && draft.text === sent.text ? '' : draft.text,
})
