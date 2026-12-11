import { Effect, Schema } from 'effect'
import { HttpServerRequest, HttpServerResponse } from 'effect/http'

const EchoInput = Schema.Struct({
  text: Schema.String,
})

const EchoBody = Schema.Struct({
  text: Schema.String,
})

export const main = Effect.gen(function* () {
  yield* Agent.Tools.register({
    name: 'echo',
    description: 'Echo text back to the caller',
    scope: ['chat'],
    input: EchoInput,
    run: input => Effect.succeed({ text: input.text }),
  })

  yield* Agent.Http.route(
    'POST',
    '/echo',
    Effect.gen(function* () {
      const body = yield* HttpServerRequest.schemaBodyJson(EchoBody)
      yield* Agent.Kv.set('example/last-text', body.text)
      const stored = yield* Agent.Kv.get('example/last-text')
      return yield* HttpServerResponse.json({
        text: body.text,
        stored: stored?.value ?? null,
      })
    }),
    { auth: 'public' },
  )

  yield* Agent.Log.info('example plugin registered')
})
