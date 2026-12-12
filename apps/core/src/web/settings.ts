import { DateTime, Effect } from 'effect'
import { SqlClient } from 'effect/sql'
import { general, usage } from '../storage/settings.ts'
import { ok, rpc } from './rpc.ts'

export const settingsRoutes = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  return [
    rpc('general.get', () => general),
    rpc('general.setInstructions', p =>
      sql`insert or replace into instructions values(1,${p.text})`.pipe(Effect.as(ok)),
    ),
    rpc('general.resetInstructions', () => sql`delete from instructions`.pipe(Effect.as(ok))),
    rpc('general.setAutoRespond', p =>
      sql`update settings set auto_respond=${Number(p.enabled)}`.pipe(Effect.as(ok)),
    ),
    rpc('general.setWebHome', p =>
      (p.enabled
        ? sql`insert or replace into homes values('web','dm:owner')`
        : sql`delete from homes where messenger='web'`
      ).pipe(Effect.as(ok)),
    ),
    rpc('general.setTimezone', p =>
      DateTime.zoneMakeNamedEffect(p.timezone).pipe(
        Effect.andThen(sql`insert or replace into clock values(1,${p.timezone})`),
        Effect.as(ok),
      ),
    ),
    rpc('usage.get', p => usage(p.days)),
  ] as const
})
