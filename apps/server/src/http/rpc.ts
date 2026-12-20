import { Effect, Schema } from 'effect'
import { changed } from '@blob-1/shared'
import {
  PresenceFrame,
  requests,
  type RequestType,
  type RequestPayload,
  type ReplyPayload,
} from '@blob-1/contracts'

const api: {
  [K in RequestType]: {
    request: Schema.Decoder<RequestPayload<K>>
    reply: Schema.Decoder<ReplyPayload<K>>
  }
} = requests
const mutationTopic = (key: RequestType) => {
  if (
    /\.(get|list|history|thread|unread|status|surface|page|invoke|read|logs|occurrences|githubPreview|send|markRead)$/.test(
      key,
    )
  )
    return
  if (key === 'general.setTimezone' || /^(schedules|watches|checkin)\./.test(key)) return 'schedule'
  if (/^(models|providers|general)\./.test(key)) return 'models'
  return key.split('.')[0]
}
export const rpc = <K extends RequestType, E, R>(
  key: K,
  run: (data: RequestPayload<K>) => Effect.Effect<ReplyPayload<K>, E, R>,
) => {
  const decode = Schema.decodeUnknownEffect(api[key].request)
  const reply = Schema.decodeUnknownEffect(api[key].reply)
  const topic = mutationTopic(key)
  return [
    key,
    (payload: Schema.Json) =>
      decode(payload).pipe(
        Effect.flatMap(run),
        Effect.flatMap(reply),
        Effect.tap(() => (topic ? changed(topic) : Effect.void)),
      ),
  ] as const
}
const RpcFrame = Schema.Struct({
  id: Schema.String,
  type: Schema.String,
  payload: Schema.optional(Schema.Json),
  params: Schema.optional(Schema.Json),
})
const Message = Schema.fromJsonString(Schema.Union([PresenceFrame, RpcFrame]))
export const decodeMessage = Schema.decodeUnknownEffect(Message)
