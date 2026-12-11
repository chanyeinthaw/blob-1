import { Context, Effect, Layer } from 'effect'

import { PluginClient } from '../internal.ts'

export type LogLevel = 'debug' | 'info' | 'warn' | 'error'

export interface LogService {
  readonly log: (level: LogLevel, text: string) => Effect.Effect<void>
  readonly debug: (text: string) => Effect.Effect<void>
  readonly info: (text: string) => Effect.Effect<void>
  readonly warn: (text: string) => Effect.Effect<void>
  readonly error: (text: string) => Effect.Effect<void>
}

export class Log extends Context.Service<Log, LogService>()(
  '@blob-1/plugin-callbacks/agent/services/log',
) {
  static readonly log = (level: LogLevel, text: string) =>
    Effect.flatMap(Log, service => service.log(level, text))
  static readonly debug = Effect.fn('Log.debug')((text: string) =>
    Effect.flatMap(Log, service => service.debug(text)),
  )
  static readonly info = Effect.fn('Log.info')((text: string) =>
    Effect.flatMap(Log, service => service.info(text)),
  )
  static readonly warn = Effect.fn('Log.warn')((text: string) =>
    Effect.flatMap(Log, service => service.warn(text)),
  )
  static readonly error = Effect.fn('Log.error')((text: string) =>
    Effect.flatMap(Log, service => service.error(text)),
  )

  static readonly layer = Layer.effect(
    Log,
    Effect.gen(function* () {
      const { client } = yield* PluginClient
      const log = (level: LogLevel, text: string) =>
        client.log({ level, text }, { discard: true }).pipe(Effect.ignore)
      return Log.of({
        log,
        debug: Effect.fn('Log.debug')((text: string) => log('debug', text)),
        info: Effect.fn('Log.info')((text: string) => log('info', text)),
        warn: Effect.fn('Log.warn')((text: string) => log('warn', text)),
        error: Effect.fn('Log.error')((text: string) => log('error', text)),
      })
    }),
  )
}
