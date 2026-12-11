import type { RequestPayload, SecretsPayload } from '@blob-1/contracts'
import { Effect } from 'effect'

import { requireAgent } from './data.ts'
import type { HandlerDeps } from './typesInternal.ts'

const validSecretName = (name: string) =>
  name.length > 0 && name.length <= 64 && !name.startsWith('.') && /^[A-Za-z0-9_.-]+$/.test(name)

const secretNameError =
  "name must be 1-64 of letters, digits, '_', '.' or '-', not starting with '.'"

const errorMessage = (error: { readonly message: string }) => error.message

const secretsReply = Effect.fn('WebApi.secretsReply')(function* (
  deps: HandlerDeps,
  agentId: string,
) {
  const secrets = yield* deps.secrets.list(agentId).pipe(Effect.mapError(errorMessage))
  const publicUrl = yield* deps.secrets.publicUrl.pipe(Effect.mapError(errorMessage))
  return {
    publicUrl: publicUrl ?? null,
    secrets: secrets.map(secret => ({
      name: secret.name,
      createdAt: secret.createdAt,
      updatedAt: secret.updatedAt,
    })),
  } satisfies SecretsPayload
})

export const listSecrets = (deps: HandlerDeps) =>
  Effect.fn('WebApi.listSecrets')(function* (payload: RequestPayload<'secrets.list'>) {
    yield* requireAgent(deps.sql, payload.agentId)
    return yield* secretsReply(deps, payload.agentId)
  })

export const setSecret = (deps: HandlerDeps) =>
  Effect.fn('WebApi.setSecret')(function* (payload: RequestPayload<'secrets.set'>) {
    yield* requireAgent(deps.sql, payload.agentId)
    if (!validSecretName(payload.name)) return yield* Effect.fail(secretNameError)
    if (payload.value.length === 0) return yield* Effect.fail('value cannot be empty')
    yield* deps.secrets
      .set(payload.agentId, payload.name, payload.value)
      .pipe(Effect.mapError(errorMessage))
    return yield* secretsReply(deps, payload.agentId)
  })

export const removeSecret = (deps: HandlerDeps) =>
  Effect.fn('WebApi.removeSecret')(function* (payload: RequestPayload<'secrets.remove'>) {
    yield* requireAgent(deps.sql, payload.agentId)
    yield* deps.secrets.remove(payload.agentId, payload.name).pipe(Effect.mapError(errorMessage))
    return yield* secretsReply(deps, payload.agentId)
  })

export const importSecrets = (deps: HandlerDeps) =>
  Effect.fn('WebApi.importSecrets')(function* (payload: RequestPayload<'secrets.importFromAgent'>) {
    yield* requireAgent(deps.sql, payload.agentId)
    yield* requireAgent(deps.sql, payload.fromAgentId)
    for (const name of payload.names) {
      if (!validSecretName(name)) return yield* Effect.fail(secretNameError)
      const value = yield* deps.secrets
        .value(payload.fromAgentId, name)
        .pipe(Effect.mapError(errorMessage))
      if (value === undefined) {
        return yield* Effect.fail(`secret '${name}' does not exist on '${payload.fromAgentId}'`)
      }
      yield* deps.secrets.set(payload.agentId, name, value).pipe(Effect.mapError(errorMessage))
    }
    return yield* secretsReply(deps, payload.agentId)
  })

export const requestSecret = (deps: HandlerDeps) =>
  Effect.fn('WebApi.requestSecret')(function* (payload: RequestPayload<'secrets.request'>) {
    yield* requireAgent(deps.sql, payload.agentId)
    const link = yield* deps.secrets
      .createRequest({
        agentId: payload.agentId,
        name: payload.name,
        label: payload.label ?? undefined,
      })
      .pipe(Effect.mapError(errorMessage))
    return { url: link.url, expiresAt: link.expiresAt }
  })

export const secretsHandlers = (deps: HandlerDeps) => ({
  'secrets.list': listSecrets(deps),
  'secrets.set': setSecret(deps),
  'secrets.remove': removeSecret(deps),
  'secrets.importFromAgent': importSecrets(deps),
  'secrets.request': requestSecret(deps),
})
