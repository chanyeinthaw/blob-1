import type { RequestPayload } from '@blob-1/contracts'
import { DateTime, Effect } from 'effect'
import { SqlClient } from 'effect/sql'
import { general, usage } from './settings.ts'
import { ok } from '@blob-1/shared'

export const preferences = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  return {
    generalGet: () => general,
    generalSetInstructions: (p: RequestPayload<'general.setInstructions'>) =>
      sql`insert or replace into instructions values(1,${p.text})`.pipe(Effect.as(ok)),
    generalResetInstructions: () => sql`delete from instructions`.pipe(Effect.as(ok)),
    generalSetAutoRespond: (p: RequestPayload<'general.setAutoRespond'>) =>
      sql`update settings set auto_respond=${Number(p.enabled)}`.pipe(Effect.as(ok)),
    generalSetTimezone: (p: RequestPayload<'general.setTimezone'>) =>
      DateTime.zoneMakeNamedEffect(p.timezone).pipe(
        Effect.andThen(sql`insert or replace into clock values(1,${p.timezone})`),
        Effect.as(ok),
      ),
    usageGet: (p: RequestPayload<'usage.get'>) => usage(p.days),
  }
})
