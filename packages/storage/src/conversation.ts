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
    where kind='user' or (kind='tool' and text like 'send {%')
    order by i desc limit ${limit}`
  const whereOf = Effect.fn('recentConversation.where')(function* (id: number) {
    const [row] = yield* sql<{
      meta: string | null
    }>`select meta from memory_messages where i=${id}`
    const meta = row?.meta ? yield* Effect.option(userMeta(row.meta)) : Option.none()
    return Option.match(meta, { onNone: () => 'chat', onSome: m => m.where ?? 'chat' })
  })
  const entries = yield* Effect.forEach(rows.toReversed(), row =>
    Effect.gen(function* () {
      if (row.kind === 'user') {
        const meta = row.meta ? yield* Effect.option(userMeta(row.meta)) : Option.none()
        return entry(
          Option.match(meta, { onNone: () => 'chat', onSome: m => m.where ?? 'chat' }),
          Option.match(meta, { onNone: () => 'owner', onSome: m => m.author?.name ?? 'owner' }),
          clip(row.text),
        )
      }
      const args = yield* Effect.option(sendArgs(row.text.slice(5)))
      if (Option.isNone(args) || !args.value.text) return Option.none()
      const { reply, to } = args.value
      const where = reply?.startsWith('m')
        ? yield* whereOf(Number(reply.slice(1)))
        : to === 'home'
          ? 'home'
          : 'chat'
      return entry(where, null, clip(args.value.text))
    }),
  )
  return entries.flatMap(item => (Option.isSome(item) ? [item.value] : []))
})
