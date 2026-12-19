import { Effect, Option, Schema } from 'effect'
import { SqlClient } from 'effect/sql'

const userMeta = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      where: Schema.optional(Schema.String),
      author: Schema.optional(Schema.Struct({ name: Schema.String })),
    }),
  ),
)
const sendArgs = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      title: Schema.optional(Schema.String),
      text: Schema.optional(Schema.String),
      reply: Schema.optional(Schema.String),
      to: Schema.optional(Schema.String),
    }),
  ),
)

interface Row {
  readonly i: number
  readonly kind: string
  readonly text: string
  readonly meta: string | null
}

const entry = (where: string, author: string | null, text: string) =>
  Option.some({ where, author, text })
const clip = (text: string) => (text.length > 200 ? text.slice(0, 199) + '…' : text)

export const recentConversation = Effect.fn('recentConversation')(function* (limit: number) {
  const sql = yield* SqlClient.SqlClient
  const rows = yield* sql<Row>`select i,kind,text,meta from memory_messages
    where kind='user' or (kind='tool' and (text like 'send {%' or text like 'notify {%'))
    order by i desc limit ${limit}`
  const whereOf = Effect.fn('recentConversation.where')(function* (id: number) {
    const [row] = yield* sql<{
      meta: string | null
    }>`select meta from memory_messages where i=${id}`
    const meta = row?.meta ? yield* Effect.option(userMeta(row.meta)) : Option.none()
    return Option.match(meta, { onNone: () => 'chat', onSome: m => m.where ?? 'chat' })
  })
  const toolEntry = Effect.fn('recentConversation.tool')(function* (text: string) {
    const isNotify = text.startsWith('notify ')
    const args = yield* Effect.option(sendArgs(text.slice(isNotify ? 7 : 5)))
    if (Option.isNone(args)) return Option.none()
    const body = args.value.text || args.value.title
    if (!body) return Option.none()
    const { reply, to } = args.value
    const where =
      isNotify || to === 'home'
        ? 'home'
        : reply?.startsWith('m')
          ? yield* whereOf(Number(reply.slice(1)))
          : 'chat'
    return entry(where, null, clip(body))
  })
  const entries = yield* Effect.forEach(rows.toReversed(), row =>
    Effect.gen(function* () {
      if (row.kind !== 'user') return yield* toolEntry(row.text)
      const meta = row.meta ? yield* Effect.option(userMeta(row.meta)) : Option.none()
      return entry(
        Option.match(meta, { onNone: () => 'chat', onSome: m => m.where ?? 'chat' }),
        Option.match(meta, { onNone: () => 'owner', onSome: m => m.author?.name ?? 'owner' }),
        clip(row.text),
      )
    }),
  )
  return entries.flatMap(item => (Option.isSome(item) ? [item.value] : []))
})
