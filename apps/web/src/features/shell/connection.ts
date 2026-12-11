import { Api } from '~/lib/client/api.ts'
import { AppRuntime } from '~/lib/runtime.ts'
import { Effect, Stream } from 'effect'

export const connectionAtom = AppRuntime.atom(Stream.unwrap(Effect.map(Api, api => api.status)))
