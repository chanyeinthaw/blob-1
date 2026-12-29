import { Schema } from 'effect'

const Person = Schema.Struct({ id: Schema.String, name: Schema.String, bot: Schema.Boolean })

const File = Schema.Struct({
  name: Schema.optional(Schema.String),
  mimetype: Schema.optional(Schema.String),
  size: Schema.optional(Schema.Finite),
  permalink: Schema.optional(Schema.String),
})

const Block = Schema.Struct({
  title: Schema.optional(Schema.String),
  text: Schema.optional(Schema.String),
  fallback: Schema.optional(Schema.String),
})

/** The parts of Slack's messages that matter. */
export const SlackMessage = Schema.Struct({
  channel: Schema.String,
  ts: Schema.String,
  subtype: Schema.optional(Schema.String),
  user: Schema.optional(Schema.String),
  bot_id: Schema.optional(Schema.String),
  username: Schema.optional(Schema.String),
  text: Schema.optional(Schema.String),
  thread_ts: Schema.optional(Schema.String),
  parent_user_id: Schema.optional(Schema.String),
  files: Schema.optional(Schema.Array(File)),
  attachments: Schema.optional(Schema.Array(Block)),
})
export type SlackMessage = typeof SlackMessage.Type

/** What `page.ts` found in an answer or an event. */
export const SlackNames = Schema.Struct({
  team: Schema.optional(Schema.Struct({ name: Schema.String, url: Schema.String })),
  me: Schema.optional(Person),
  people: Schema.Array(Person),
  rooms: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      /** Who a direct chat is with. */
      person: Schema.optional(Schema.String),
      gone: Schema.Boolean,
    }),
  ),
  isAllRooms: Schema.Boolean,
})
export type SlackNames = typeof SlackNames.Type

export const SlackData = Schema.Struct({
  message: Schema.optional(SlackMessage),
  names: Schema.optional(SlackNames),
})
export type SlackData = typeof SlackData.Type
