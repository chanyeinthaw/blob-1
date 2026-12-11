import { Clock, Effect } from 'effect'
import { HttpRouter, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { SqlClient } from 'effect/sql'

import { Access } from '../access/Access.ts'
import type { WebApiService } from './api/types.ts'

const AVATAR_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
const MAX_AVATAR_BYTES = 2 * 1024 * 1024

const empty = (status: number) => HttpServerResponse.empty({ status })
const text = (status: number, message: string) => HttpServerResponse.text(message, { status })

interface AvatarRow {
  readonly data: Uint8Array
  readonly content_type: string
}

const avatarRoute = (
  method: 'GET' | 'PUT' | 'DELETE',
  path: '/api/agents/:id/avatar' | '/api/bots/:id/avatar',
  api: WebApiService,
) =>
  HttpRouter.route(
    method,
    path,
    Effect.gen(function* () {
      const access = yield* Access
      const sql = yield* SqlClient.SqlClient
      const request = yield* HttpServerRequest.HttpServerRequest
      const params = yield* HttpRouter.params
      const id = params.id
      if (id === undefined) return empty(404)
      const authenticated = yield* access.authenticate(request.headers.cookie)
      if (authenticated === undefined) return empty(401)

      if (method === 'GET') {
        const rows = yield* sql<AvatarRow>`
          SELECT data, content_type FROM agent_avatars WHERE agent_id = ${id}
        `
        const row = rows[0]
        if (row === undefined) return empty(404)
        return HttpServerResponse.uint8Array(row.data, {
          status: 200,
          contentType: row.content_type,
          headers: {
            'cache-control': 'private, max-age=31536000, immutable',
            'x-content-type-options': 'nosniff',
          },
        })
      }

      const agents = yield* sql<{ readonly x: number }>`
        SELECT 1 AS x FROM agents WHERE id = ${id}
      `
      if (agents.length === 0) return empty(404)

      if (method === 'DELETE') {
        yield* sql`DELETE FROM agent_avatars WHERE agent_id = ${id}`
        yield* api.publish({ type: 'changed', topic: 'agents', agentId: id })
        return empty(204)
      }

      const contentType = (request.headers['content-type'] ?? '').split(';')[0]?.trim() ?? ''
      if (!AVATAR_TYPES.has(contentType)) {
        return text(415, 'avatar must be png, jpeg, webp or gif')
      }
      const buffer = yield* request.arrayBuffer
      const bytes = new Uint8Array(buffer)
      if (bytes.length === 0) return text(400, 'empty avatar')
      if (bytes.length > MAX_AVATAR_BYTES) return text(413, 'avatar must be at most 2 MiB')
      const updatedAt = yield* Clock.currentTimeMillis
      yield* sql`
        INSERT INTO agent_avatars (agent_id, data, content_type, updated_at)
        VALUES (${id}, ${bytes}, ${contentType}, ${updatedAt})
        ON CONFLICT (agent_id) DO UPDATE SET
          data = excluded.data,
          content_type = excluded.content_type,
          updated_at = excluded.updated_at
      `
      yield* api.publish({ type: 'changed', topic: 'agents', agentId: id })
      return empty(204)
    }).pipe(
      Effect.catchTags({
        AccessError: () => Effect.succeed(empty(500)),
        SqlError: () => Effect.succeed(empty(500)),
        HttpServerError: () => Effect.succeed(text(400, 'could not read avatar upload')),
      }),
    ),
  )

export const avatarRoutes = (api: WebApiService) => [
  avatarRoute('GET', '/api/agents/:id/avatar', api),
  avatarRoute('PUT', '/api/agents/:id/avatar', api),
  avatarRoute('DELETE', '/api/agents/:id/avatar', api),
  avatarRoute('GET', '/api/bots/:id/avatar', api),
  avatarRoute('PUT', '/api/bots/:id/avatar', api),
  avatarRoute('DELETE', '/api/bots/:id/avatar', api),
]
