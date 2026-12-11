/* oxlint-disable eslint/complexity -- The stored-meta union conversion mirrors the Rust serde variants; splitting it would obscure the wire mapping. */
import { Schema } from 'effect'

export const Kind = Schema.Literals(['user', 'assistant', 'tool', 'echo', 'work'])
export type Kind = typeof Kind.Type

export const ReportStatus = Schema.Literals(['done', 'failed', 'stopped', 'crashed'])
export type ReportStatus = typeof ReportStatus.Type

interface Place {
  readonly channel: string
  readonly thread: string | null
  readonly dm: boolean
}

export interface Person {
  readonly id: string
  readonly name: string
  readonly bot: boolean
}

export interface Attachment {
  readonly name: string
  readonly content_type: string | null
  readonly size: number
  readonly url: string
}

export interface Quote {
  readonly message: string
  readonly author: Person
  readonly text: string
  readonly attachments: ReadonlyArray<Attachment>
}

export interface Missed {
  readonly message: string
  readonly author: Person
  readonly date: string
  readonly text: string
  readonly attachments: ReadonlyArray<Attachment>
}

export type Meta =
  | Readonly<{ type: 'checkin'; time: string; home: boolean }>
  | Readonly<{
      type: 'scheduled'
      id: string
      due: string
      late: string | null
      timezone: string
      to: number | null
      for_message: string | null
      home: boolean
    }>
  | Readonly<{
      type: 'report'
      task: string
      status: ReportStatus
      for_message: string | null
    }>
  | Readonly<{
      type: 'reminder'
      task: string
      running: string
      last_activity: string
      for_message: string | null
    }>
  | Readonly<{
      type: 'event'
      source: string
      name: string
      for_message: string | null
    }>
  | Readonly<{
      type: 'message'
      messenger: string
      place: Place
      message: string
      author: Person
      to: number
      inline: boolean
      unaddressed: boolean
      location: string
      earlier: number | null
      quote: Quote | null
      attachments: ReadonlyArray<Attachment>
      missed: ReadonlyArray<Missed>
      gap_open: boolean
    }>

export interface MemoryMessage {
  readonly i: number
  readonly kind: Kind
  readonly meta: Meta | undefined
  readonly text: string
  readonly size: number
  readonly date: string
  readonly more: boolean
}

export interface MemoryNode {
  readonly l: number
  readonly i: number
  readonly text: string
  readonly size: number
}

export type ViewName = 'chat' | 'seen'

export interface Part {
  readonly l: number
  readonly i: number
}

export interface MemoryView {
  parts: Array<Part>
  batch: boolean
}

export interface ViewChange {
  readonly view: ViewName
  removed: Array<Part>
  added: Array<Part>
  batch: boolean | undefined
}

const optionalString = Schema.optionalKey(Schema.NullOr(Schema.String))
const optionalNumber = Schema.optionalKey(Schema.NullOr(Schema.Finite))
const optionalHome = Schema.optionalKey(
  Schema.NullOr(Schema.Union([Schema.Boolean, Schema.Finite])),
)

const PersonWire = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  bot: Schema.optionalKey(Schema.Boolean),
})

const PlaceWire = Schema.Struct({
  channel: Schema.String,
  thread: Schema.optionalKey(Schema.NullOr(Schema.String)),
  dm: Schema.Boolean,
})

const AttachmentWire = Schema.Struct({
  name: Schema.String,
  content_type: optionalString,
  size: Schema.Finite,
  url: Schema.String,
})

const QuoteWire = Schema.Struct({
  message: Schema.String,
  author: PersonWire,
  text: Schema.String,
  attachments: Schema.optionalKey(Schema.Array(AttachmentWire)),
})

const MissedWire = Schema.Struct({
  message: Schema.String,
  author: PersonWire,
  date: Schema.String,
  text: Schema.String,
  attachments: Schema.optionalKey(Schema.Array(AttachmentWire)),
})

export const StoredMeta = Schema.Union([
  Schema.Struct({
    type: Schema.Literal('checkin'),
    time: Schema.String,
    home: optionalHome,
  }),
  Schema.Struct({
    type: Schema.Literal('scheduled'),
    id: Schema.String,
    due: Schema.String,
    late: optionalString,
    timezone: Schema.String,
    to: optionalNumber,
    for: optionalString,
    home: optionalHome,
  }),
  Schema.Struct({
    type: Schema.Literal('report'),
    task: Schema.String,
    status: ReportStatus,
    for: optionalString,
  }),
  Schema.Struct({
    type: Schema.Literal('reminder'),
    task: Schema.String,
    running: Schema.String,
    last_activity: Schema.String,
    for: optionalString,
  }),
  Schema.Struct({
    type: Schema.Literal('event'),
    source: Schema.String,
    name: Schema.String,
    for: optionalString,
  }),
  Schema.Struct({
    type: Schema.Literal('message'),
    messenger: Schema.String,
    place: PlaceWire,
    message: Schema.String,
    author: PersonWire,
    to: Schema.Finite,
    inline: Schema.optionalKey(Schema.Boolean),
    unaddressed: Schema.optionalKey(Schema.Boolean),
    where: Schema.String,
    earlier: optionalNumber,
    quote: Schema.optionalKey(Schema.NullOr(QuoteWire)),
    attachments: Schema.optionalKey(Schema.Array(AttachmentWire)),
    missed: Schema.optionalKey(Schema.Array(MissedWire)),
  }),
])
export type StoredMeta = typeof StoredMeta.Type

const home = (value: boolean | number | null | undefined) =>
  value === true || (value !== false && value !== null && value !== undefined)

const person = (value: typeof PersonWire.Type) => ({
  id: value.id,
  name: value.name,
  bot: value.bot ?? false,
})

const place = (value: typeof PlaceWire.Type) => ({
  channel: value.channel,
  thread: value.thread ?? null,
  dm: value.dm,
})

const attachment = (value: typeof AttachmentWire.Type) => ({
  name: value.name,
  content_type: value.content_type ?? null,
  size: value.size,
  url: value.url,
})

const quote = (value: typeof QuoteWire.Type) => ({
  message: value.message,
  author: person(value.author),
  text: value.text,
  attachments: (value.attachments ?? []).map(attachment),
})

const missed = (value: typeof MissedWire.Type) => ({
  message: value.message,
  author: person(value.author),
  date: value.date,
  text: value.text,
  attachments: (value.attachments ?? []).map(attachment),
})

export const metaFromStored = (value: StoredMeta) => {
  switch (value.type) {
    case 'checkin':
      return { type: 'checkin' as const, time: value.time, home: home(value.home) }
    case 'scheduled':
      return {
        type: 'scheduled' as const,
        id: value.id,
        due: value.due,
        late: value.late ?? null,
        timezone: value.timezone,
        to: value.to ?? null,
        for_message: value.for ?? null,
        home: home(value.home),
      }
    case 'report':
      return {
        type: 'report' as const,
        task: value.task,
        status: value.status,
        for_message: value.for ?? null,
      }
    case 'reminder':
      return {
        type: 'reminder' as const,
        task: value.task,
        running: value.running,
        last_activity: value.last_activity,
        for_message: value.for ?? null,
      }
    case 'event':
      return {
        type: 'event' as const,
        source: value.source,
        name: value.name,
        for_message: value.for ?? null,
      }
    case 'message':
      return {
        type: 'message' as const,
        messenger: value.messenger,
        place: place(value.place),
        message: value.message,
        author: person(value.author),
        to: value.to,
        inline: value.inline ?? false,
        unaddressed: value.unaddressed ?? false,
        location: value.where,
        earlier: value.earlier ?? null,
        quote: value.quote ? quote(value.quote) : null,
        attachments: (value.attachments ?? []).map(attachment),
        missed: (value.missed ?? []).map(missed),
        gap_open: false,
      }
  }
}

const personToStored = (value: Person) => ({
  id: value.id,
  name: value.name,
  bot: value.bot,
})

const attachmentToStored = (value: Attachment) => ({
  name: value.name,
  content_type: value.content_type,
  size: value.size,
  url: value.url,
})

const quoteToStored = (value: Quote) => ({
  message: value.message,
  author: personToStored(value.author),
  text: value.text,
  attachments: value.attachments.map(attachmentToStored),
})

const missedToStored = (value: Missed) => ({
  message: value.message,
  author: personToStored(value.author),
  date: value.date,
  text: value.text,
  attachments: value.attachments.map(attachmentToStored),
})

export const metaToStored = (meta: Meta) => {
  switch (meta.type) {
    case 'checkin':
      return { type: 'checkin' as const, time: meta.time, home: meta.home }
    case 'scheduled':
      return {
        type: 'scheduled' as const,
        id: meta.id,
        due: meta.due,
        late: meta.late,
        timezone: meta.timezone,
        to: meta.to,
        for: meta.for_message,
        home: meta.home,
      }
    case 'report':
      return {
        type: 'report' as const,
        task: meta.task,
        status: meta.status,
        for: meta.for_message,
      }
    case 'reminder':
      return {
        type: 'reminder' as const,
        task: meta.task,
        running: meta.running,
        last_activity: meta.last_activity,
        for: meta.for_message,
      }
    case 'event': {
      const encoded: Schema.MutableJsonObject = {
        type: 'event' as const,
        source: meta.source,
        name: meta.name,
      }
      if (meta.for_message !== null) encoded.for = meta.for_message
      return encoded
    }
    case 'message':
      return {
        type: 'message' as const,
        messenger: meta.messenger,
        place: {
          channel: meta.place.channel,
          thread: meta.place.thread,
          dm: meta.place.dm,
        },
        message: meta.message,
        author: personToStored(meta.author),
        to: meta.to,
        inline: meta.inline,
        unaddressed: meta.unaddressed,
        where: meta.location,
        earlier: meta.earlier,
        quote: meta.quote ? quoteToStored(meta.quote) : null,
        attachments: meta.attachments.map(attachmentToStored),
        missed: meta.missed.map(missedToStored),
      }
  }
}
