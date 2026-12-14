import { DateTime, Effect, Predicate, Schema } from 'effect'
import { escape } from '../shared/encoding.ts'
const optionalReply = Schema.optional(Schema.NullOr(Schema.String))
const author = Schema.Struct({
  name: Schema.String,
  id: Schema.String,
  bot: Schema.optional(Schema.Boolean),
})
const attachment = Schema.Struct({
  name: Schema.String,
  content_type: Schema.optional(Schema.NullOr(Schema.String)),
  size: Schema.optional(Schema.NullOr(Schema.Number)),
  url: Schema.String,
})
const quoted = Schema.Struct({
  author,
  message: Schema.String,
  text: Schema.String,
  attachments: Schema.optional(Schema.Array(attachment)),
})
const missed = Schema.Struct({ ...quoted.fields, date: Schema.String })
const metadata = Schema.Union([
  Schema.Struct({
    type: Schema.Literal('message'),
    messenger: Schema.String,
    images: Schema.optional(Schema.Array(Schema.String)),
    author,
    to: Schema.Int,
    where: Schema.String,
    earlier: Schema.optional(Schema.NullOr(Schema.Int)),
    inline: Schema.optional(Schema.Boolean),
    unaddressed: Schema.optional(Schema.Boolean),
    quote: Schema.optional(Schema.NullOr(quoted)),
    attachments: Schema.optional(Schema.Array(attachment)),
    missed: Schema.optional(Schema.Array(missed)),
  }),
  Schema.Struct({
    type: Schema.Literal('report'),
    task: Schema.String,
    status: Schema.String,
    for: optionalReply,
  }),
  Schema.Struct({
    type: Schema.Literal('reminder'),
    task: Schema.String,
    running: Schema.String,
    last_activity: Schema.String,
    for: optionalReply,
  }),
  Schema.Struct({
    type: Schema.Literal('event'),
    source: Schema.String,
    name: Schema.String,
    for: optionalReply,
  }),
  Schema.Struct({
    type: Schema.Literal('scheduled'),
    id: Schema.String,
    due: Schema.String,
    timezone: Schema.String,
    late: optionalReply,
    to: Schema.optional(Schema.NullOr(Schema.Number)),
    home: Schema.optional(Schema.Boolean),
    for: optionalReply,
  }),
  Schema.Struct({
    type: Schema.Literal('checkin'),
    time: Schema.String,
    home: Schema.optional(Schema.Boolean),
  }),
])
export type Meta = typeof metadata.Type
const storedMeta = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.JsonObject))
const decode = Schema.decodeUnknownEffect(metadata)
export const decodeMeta = Effect.fn('decodeMeta')(function* (encoded: string) {
  const row = yield* storedMeta(encoded)
  return yield* decode({
    ...row,
    messenger: row.messenger ?? row.interface,
    home: Predicate.isNumber(row.home) || row.home === true,
  })
})
export const source = (m: Meta) => {
  switch (m.type) {
    case 'message':
      return m.messenger + ' @' + m.author.name + ' in ' + m.where
    case 'report':
      return 'task ' + m.task + ', ' + m.status
    case 'reminder':
      return 'reminder for task ' + m.task
    case 'event':
      return m.source + ' ' + m.name
    case 'scheduled':
      return 'scheduled ' + m.id
    case 'checkin':
      return 'checkin'
  }
}
export const localDate = (utc: string, zone: string) => {
  const date = DateTime.makeZonedUnsafe(utc, { timeZone: zone })
  const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][DateTime.toParts(date).weekDay]
  return day + ' ' + DateTime.formatIsoOffset(date).slice(0, 16).replace('T', ' ') + ' ' + zone
}
const attr = (name: string, value?: string | number | null) =>
  value == null ? '' : ` ${name}="${escape(String(value)).replaceAll('"', '&quot;')}"`
const flag = (name: string, enabled?: boolean) => (enabled ? attr(name, 'true') : '')
const attachments = (items: readonly (typeof attachment.Type)[] = []) =>
  items
    .map(
      a =>
        '<attachment' +
        attr('name', a.name) +
        attr('type', a.content_type) +
        attr('size', a.size) +
        attr('url', a.url) +
        '/>\n',
    )
    .join('')
const quote = (q: typeof quoted.Type) =>
  '<quote' +
  attr('author', q.author.id) +
  attr('author_name', q.author.name) +
  attr('message', q.message) +
  flag('bot', q.author.bot) +
  '>\n' +
  attachments(q.attachments) +
  escape(q.text) +
  '\n</quote>\n'
const missedMessages = (items: readonly (typeof missed.Type)[] = []) =>
  items.length
    ? '<missed>\n' +
      items
        .map(
          q =>
            '<message' +
            attr('author', q.author.id) +
            attr('author_name', q.author.name) +
            attr('message', q.message) +
            attr('date', q.date) +
            flag('bot', q.author.bot) +
            '>\n' +
            attachments(q.attachments) +
            escape(q.text) +
            '\n</message>\n',
        )
        .join('') +
      '</missed>\n'
    : ''
const message = (m: Extract<Meta, { type: 'message' }>, id: number, t: string, input: string) =>
  `<message${attr('messenger', m.messenger)} reply="m${id}" to="d${m.to}"${attr('author', m.author.id)}${attr('author_name', m.author.name)}${attr('where', m.where)}${t}${attr('earlier', m.earlier)}${m.inline ? ' mode="inline"' : ''}${flag('unaddressed', m.unaddressed)}${flag('bot', m.author.bot)}>\n${missedMessages(m.missed)}${m.quote ? quote(m.quote) : ''}${attachments(m.attachments)}${input}\n</message>`
const replyAttribute = (m: Meta) => ('for' in m ? attr('for', m.for) : '')
const homeAttribute = (m: Meta) => ('home' in m && m.home ? ' home="home"' : '')
export function renderInput(id: number, body: string, m?: Meta, time?: string) {
  const t = attr('time', time)
  const input = escape(body)
  if (!m) return `<message${t}>\n${input}\n</message>`
  const reply = replyAttribute(m),
    home = homeAttribute(m)
  switch (m.type) {
    case 'message':
      return message(m, id, t, input)
    case 'report':
      return `<report${attr('task', m.task)}${attr('status', m.status)}${reply}>\n${input}\n</report>`
    case 'event':
      return `<event${attr('source', m.source)}${attr(m.source === 'job' ? 'id' : 'name', m.name)}${reply}${t}>\n${input}\n</event>`
    case 'reminder':
      return `<reminder${attr('task', m.task)}${attr('running', m.running)}${attr('last_activity', m.last_activity)}${reply}>\n${input}\n</reminder>`
    case 'scheduled':
      return `<scheduled${attr('id', m.id)}${attr('due', m.due + ' ' + m.timezone)}${attr('late', m.late)}${attr('to', m.to == null ? null : 'd' + m.to)}${reply}${home}>\n${input}\n</scheduled>`
    case 'checkin':
      return `<checkin${attr('time', m.time)}${home}>\n${body}\n</checkin>`
  }
}
