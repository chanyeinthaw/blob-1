import { Schema } from 'effect'
import { OkReply } from './shared.ts'

export const MiniApp = Schema.Struct({
  title: Schema.NonEmptyString,
  icon: Schema.optional(Schema.String),
  iconBackground: Schema.optional(
    Schema.String.check(Schema.isPattern(/^#(?:[0-9a-f]{3}){1,2}$/i)),
  ),
})
export type MiniApp = typeof MiniApp.Type

export const MiniAppPage = Schema.Struct({
  title: Schema.optional(Schema.NonEmptyString),
  entry: Schema.NonEmptyString,
  icon: Schema.optional(Schema.NonEmptyString),
  iconBackground: MiniApp.fields.iconBackground,
})
export const MiniAppSurface = Schema.Struct({
  component: Schema.Literal('MiniApp'),
  id: Schema.NonEmptyString,
  title: Schema.optional(Schema.NonEmptyString),
  params: Schema.optional(Schema.JsonObject),
})
export type MiniAppSurface = typeof MiniAppSurface.Type

export const MiniAppCall = Schema.Struct({
  method: Schema.Literals([
    'kv.get',
    'kv.list',
    'kv.set',
    'kv.delete',
    'functions.call',
    'functions.list',
  ]),
  args: Schema.JsonObject,
})
export const miniAppRequests = {
  'extensions.page': {
    request: Schema.Struct({ id: Schema.NonEmptyString }),
    reply: Schema.Struct({ html: Schema.String }),
  },
  'extensions.invoke': {
    request: Schema.Struct({
      id: Schema.NonEmptyString,
      ...MiniAppCall.fields,
    }),
    reply: Schema.Json,
  },
  'extensions.reload': { request: Schema.Struct({ id: Schema.NonEmptyString }), reply: OkReply },
} as const
