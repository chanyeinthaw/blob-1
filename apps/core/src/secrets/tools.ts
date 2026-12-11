import { BunServices } from '@effect/platform-bun'
import { Context, DateTime, Effect, Layer, Option, Path, Predicate, Schema } from 'effect'

import type { Tool, ToolContext, ToolOutput } from '../toolkit/Tool.ts'
import { ToolError } from '../toolkit/Tool.ts'
import { takeFile, writeSecret } from '../workspace/index.ts'
import { SecretsStore } from './store.ts'
import {
  DEFAULT_FILE_TTL_MINUTES,
  DEFAULT_SHARE_TTL_MINUTES,
  MAX_FILE_TTL_MINUTES,
  MAX_LABEL_CHARS,
  MAX_SHARE_TTL_MINUTES,
  REQUEST_TTL_SECS,
} from './types.ts'

const SHARE_OPEN = '[share:'
const HANDLE_LENGTH = 16

const RequestInput = Schema.Struct({
  name: Schema.String,
  label: Schema.optionalKey(Schema.NullOr(Schema.String)),
  plugin: Schema.optionalKey(Schema.NullOr(Schema.String)),
})

const ReadInput = Schema.Struct({
  name: Schema.String,
  ttl_minutes: Schema.optionalKey(Schema.NullOr(Schema.Int)),
})

const ShareInput = Schema.Struct({
  name: Schema.optionalKey(Schema.NullOr(Schema.String)),
  path: Schema.optionalKey(Schema.NullOr(Schema.String)),
  label: Schema.optionalKey(Schema.NullOr(Schema.String)),
  ttl_minutes: Schema.optionalKey(Schema.NullOr(Schema.Int)),
})

const decodeToolArguments = <S extends Schema.Constraint>(name: string, schema: S, args: string) =>
  Schema.decodeEffect(Schema.fromJsonString(schema))(args).pipe(
    Effect.mapError(
      error => new ToolError({ message: `Invalid arguments for tool "${name}": ${error.message}` }),
    ),
  )

const asToolError = (error: { readonly message: string }) =>
  new ToolError({ message: error.message })

const rustRfc3339 = (seconds: number) => {
  const dateTime = DateTime.make(seconds * 1000)
  return Option.isSome(dateTime)
    ? DateTime.formatIso(dateTime.value).replace('.000Z', '+00:00')
    : String(seconds)
}

const findHandle = (text: string) => {
  let from = 0
  for (;;) {
    const start = text.indexOf(SHARE_OPEN, from)
    if (start === -1) return undefined
    const idStart = start + SHARE_OPEN.length
    const idEnd = idStart + 4 + HANDLE_LENGTH
    const id = text.slice(idStart, idEnd)
    if (
      id.length === 4 + HANDLE_LENGTH &&
      id.startsWith('shr_') &&
      /^[A-Za-z0-9]{16}$/.test(id.slice(4)) &&
      text.startsWith(']', idEnd)
    ) {
      return { start, end: idEnd + 1, id }
    }
    from = idStart
  }
}

const decodeJsonArguments = Schema.decodeEffect(Schema.fromJsonString(Schema.Json))
const encodeJsonArguments = Schema.encodeEffect(Schema.fromJsonString(Schema.Json))
const isJsonArray = (value: Schema.Json): value is Schema.JsonArray => Array.isArray(value)

const isJsonObject = (value: Schema.Json): value is Schema.JsonObject =>
  !isJsonArray(value) && Predicate.isObject(value)

// oxlint-disable-next-line anti-slop/no-return-type-annotations -- recursive canonical JSON requires a stable recursive type
const canonicalJson = (value: Schema.Json): Schema.MutableJson => {
  if (isJsonArray(value)) return value.map(item => canonicalJson(item))
  if (isJsonObject(value)) {
    const object: Schema.MutableJsonObject = {}
    const entries = Object.entries(value).toSorted(([left], [right]) => left.localeCompare(right))
    for (const [key, item] of entries) {
      object[key] = canonicalJson(item)
    }
    return object
  }
  return value
}

type ShareTarget =
  | { readonly type: 'name'; readonly name: string }
  | { readonly type: 'path'; readonly path: string }

const shareTarget = (input: typeof ShareInput.Type) => {
  if (input.name != null && input.path == null) {
    return { type: 'name', name: input.name.trim() } as const
  }
  if (input.path != null && input.name == null) {
    return { type: 'path', path: input.path } as const
  }
  return undefined
}

export interface SecretToolsConfig {
  readonly secretDirectory: (context: ToolContext) => string
}

export interface SecretToolset {
  readonly requestSecret: Tool
  readonly secret: Tool
  readonly secrets: Tool
  readonly shareSecret: Tool
  readonly shareStoredSecret: Tool
  readonly expandSendShares: (argumentsJson: string) => Effect.Effect<string, ToolError>
}

const makeRun =
  (
    run: (
      args: string,
      context: ToolContext,
    ) => Effect.Effect<ToolOutput, { readonly message: string }>,
  ) =>
  (args: string, context: ToolContext) =>
    run(args, context).pipe(Effect.mapError(asToolError))

const makeSecretTools = Effect.fn('SecretTools.make')(function* (config: SecretToolsConfig) {
  const store = yield* SecretsStore
  const pathService = yield* Path.Path

  const requestRun = makeRun(
    Effect.fn('SecretTools.request')(function* (args: string, context: ToolContext) {
      const input = yield* decodeToolArguments('request_secret', RequestInput, args)
      const label = input.label?.trim()
      const link = yield* store.createRequest({
        agentId: context.agentId,
        name: input.name.trim(),
        label: label === undefined || label === '' ? undefined : label,
        plugin: input.plugin?.trim(),
      })
      return {
        content: `url: ${link.url}\nexpires_in_minutes: ${REQUEST_TTL_SECS / 60}`,
      }
    }),
  )

  const readRun = makeRun(
    Effect.fn('SecretTools.read')(function* (args: string, context: ToolContext) {
      const input = yield* decodeToolArguments('secret', ReadInput, args)
      const minutes = input.ttl_minutes ?? DEFAULT_FILE_TTL_MINUTES
      if (minutes < 1 || minutes > MAX_FILE_TTL_MINUTES) {
        return yield* new ToolError({
          message: `ttl_minutes must be between 1 and ${MAX_FILE_TTL_MINUTES}`,
        })
      }
      const name = input.name.trim()
      const plaintext = yield* store.value(context.agentId, name)
      if (plaintext === undefined) {
        const secrets = yield* store.list(context.agentId)
        const names = secrets.map(secret => secret.name)
        return yield* new ToolError({
          message:
            names.length === 0
              ? `no secret named '${name}', and none are stored`
              : `no secret named '${name}'; stored: ${names.join(', ')}`,
        })
      }
      const path = yield* writeSecret({
        dir: config.secretDirectory(context),
        name,
        value: plaintext,
        ttl: minutes * 60_000,
      })
      return { content: `path: ${path}\ndeleted_in_minutes: ${minutes}` }
    }),
  )

  const validateShareInput = Effect.fnUntraced(function* (input: typeof ShareInput.Type) {
    const minutes = input.ttl_minutes ?? DEFAULT_SHARE_TTL_MINUTES
    if (minutes < 1 || minutes > MAX_SHARE_TTL_MINUTES) {
      return yield* new ToolError({
        message: `ttl_minutes must be between 1 and ${MAX_SHARE_TTL_MINUTES}`,
      })
    }
    const trimmedLabel = input.label?.trim()
    const label = trimmedLabel === undefined || trimmedLabel === '' ? undefined : trimmedLabel
    if (label !== undefined && [...label].length > MAX_LABEL_CHARS) {
      return yield* new ToolError({
        message: `label must be at most ${MAX_LABEL_CHARS} characters`,
      })
    }
    const target = shareTarget(input)
    if (target === undefined) {
      return yield* new ToolError({ message: 'give exactly one of name or path' })
    }
    return { minutes, label, target }
  })

  const resolveShareTarget = Effect.fnUntraced(function* (
    target: ShareTarget,
    context: ToolContext,
  ) {
    if (target.type === 'name') {
      const stored = yield* store.value(context.agentId, target.name)
      if (stored === undefined) {
        return yield* new ToolError({ message: `no secret named '${target.name}'` })
      }
      return { name: target.name, plaintext: stored }
    }
    if (context.scope !== 'task') {
      return yield* new ToolError({
        message: 'only a task can share a file; share a stored secret by name',
      })
    }
    const name = pathService.basename(target.path)
    if (name === '') {
      return yield* new ToolError({ message: `${target.path} is not a file` })
    }
    const plaintext = yield* takeFile(context.workspace, target.path)
    return { name, plaintext }
  })

  const shareEffect = Effect.fn('SecretTools.share')(function* (
    args: string,
    context: ToolContext,
  ) {
    const input = yield* decodeToolArguments('share_secret', ShareInput, args)
    const validated = yield* validateShareInput(input)
    const baseUrl = yield* store.publicUrl
    if (baseUrl === undefined) {
      return yield* new ToolError({
        message:
          'public URL is not configured; start agent serve with --public-url to share secrets',
      })
    }
    const target = yield* resolveShareTarget(validated.target, context)
    const share = yield* store.createShare({
      agentId: context.agentId,
      name: target.name,
      label: validated.label,
      value: target.plaintext,
      ttlMinutes: validated.minutes,
    })
    return {
      content: `share: ${share.id}\nsend_as: [share:${share.id}]\nexpires_in_minutes: ${validated.minutes}`,
    }
  })
  const shareRun = makeRun(shareEffect)

  const expandSendShares = Effect.fn('SecretTools.expandSendShares')(function* (
    argumentsJson: string,
  ) {
    const parsed = yield* decodeJsonArguments(argumentsJson).pipe(
      Effect.mapError(
        error => new ToolError({ message: `arguments must be JSON: ${error.message}` }),
      ),
    )
    if (!isJsonObject(parsed)) return argumentsJson
    const text = parsed['text']
    if (!Predicate.isString(text) || findHandle(text) === undefined) return argumentsJson
    const baseUrl = yield* store.publicUrl.pipe(
      Effect.mapError(error => new ToolError({ message: error.message })),
    )
    if (baseUrl === undefined) {
      return yield* new ToolError({ message: 'public URL is not configured' })
    }

    let output = ''
    let rest = text
    for (;;) {
      const found = findHandle(rest)
      if (found === undefined) break
      const token = yield* store
        .shareToken(found.id)
        .pipe(Effect.mapError(error => new ToolError({ message: error.message })))
      if (token === undefined) {
        return yield* new ToolError({
          message: `share ${found.id} has expired or was already opened; share the secret again`,
        })
      }
      output += `${rest.slice(0, found.start)}${baseUrl.replace(/\/+$/, '')}/reveal/${token}`
      rest = rest.slice(found.end)
    }
    output += rest
    return yield* encodeJsonArguments(canonicalJson({ ...parsed, text: output })).pipe(
      Effect.mapError(error => new ToolError({ message: error.message })),
    )
  })

  const listRun = makeRun(
    Effect.fn('SecretTools.listTool')(function* (_args: string, context: ToolContext) {
      const secrets = yield* store.list(context.agentId)
      if (secrets.length === 0) return { content: 'no secrets stored' }
      return {
        content: secrets
          .map(secret => `${secret.name} (updated ${rustRfc3339(secret.updatedAt)})`)
          .join('\n'),
      }
    }),
  )

  const requestSecret: Tool = {
    spec: {
      name: 'request_secret',
      description:
        'Create a one-time link, valid 10 minutes, where the user enters a secret (an API key, token or password) instead of sending it in chat. Give the link to the user. When they submit it, an event tells you the secret is stored; a task can then read it with the secret tool. Submitting under an existing name replaces it. Returns the link.',
      inputSchema:
        '{"type":"object","properties":{"name":{"type":"string","pattern":"^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,63}$","description":"Name to store the secret under (e.g. github_token)"},"label":{"type":"string","description":"What to ask for, shown on the form"},"plugin":{"type":"string","description":"Plugin to store the secret for instead of the agent"}},"required":["name"]}',
    },
    scopes: ['chat', 'task'],
    run: requestRun,
  }

  const secret: Tool = {
    spec: {
      name: 'secret',
      description:
        "Put a stored secret in a private file and get the file's path; the value never enters this conversation. Use it from the file (e.g. `gh auth login --with-token < PATH`), and never print, echo or cat it. The file is deleted after ttl_minutes (default 15, max 60). An unknown name lists the stored names; ask the user for a missing one with request_secret.",
      inputSchema:
        '{"type":"object","properties":{"name":{"type":"string","description":"The secret\'s name"},"ttl_minutes":{"type":"integer","minimum":1,"maximum":60,"description":"Minutes until the file is deleted (default 15)"}},"required":["name"]}',
    },
    scopes: ['task'],
    run: readRun,
  }

  const secrets: Tool = {
    spec: {
      name: 'secrets',
      description: 'List the names of stored secrets for this bot (never returns secret values).',
      inputSchema: '{"type":"object","properties":{}}',
    },
    scopes: ['chat', 'task'],
    run: listRun,
  }

  const shareSecret: Tool = {
    spec: {
      name: 'share_secret',
      description:
        'Create a one-time link that shows the user a secret, such as a password, an API key or a whole .env file, instead of putting it in chat. Share a stored secret by name, or a text file by path; the file is deleted once it is in the link, so write a generated credential straight to a file and never print it. The link works once and expires after ttl_minutes (default 5, max 1440). Returns a share handle, not the link: put [share:<handle>] in your report, and the chat sends the user the link. Never put the value in a report. An event tells the chat when the link is opened.',
      inputSchema:
        '{"type":"object","properties":{"name":{"type":"string","description":"A stored secret to share"},"path":{"type":"string","description":"A text file to share instead (at most 64 KiB); deleted once shared"},"label":{"type":"string","description":"What it is, shown on the page"},"ttl_minutes":{"type":"integer","minimum":1,"maximum":1440,"description":"Minutes until the link expires (default 5)"}}}',
    },
    scopes: ['task'],
    run: shareRun,
  }

  const shareStoredSecret: Tool = {
    spec: {
      name: 'share_secret',
      description:
        'Create a one-time link that shows the user a stored secret instead of putting it in chat. The link works once and expires after ttl_minutes (default 5, max 1440). Returns a share handle: put [share:<handle>] in a send and the system replaces it with the link. Never send the value. An event tells you when the link is opened. To share a file, such as a generated .env, ask a task to do it.',
      inputSchema:
        '{"type":"object","properties":{"name":{"type":"string","description":"The stored secret to share"},"label":{"type":"string","description":"What it is, shown on the page"},"ttl_minutes":{"type":"integer","minimum":1,"maximum":1440,"description":"Minutes until the link expires (default 5)"}},"required":["name"]}',
    },
    scopes: ['chat'],
    run: shareRun,
  }

  return {
    requestSecret,
    secret,
    secrets,
    shareSecret,
    shareStoredSecret,
    expandSendShares,
  }
}, Effect.provide(BunServices.layer))

export class SecretTools extends Context.Service<SecretTools, SecretToolset>()(
  '@blob-1/core/secrets/tools/SecretTools',
) {
  static readonly layer = (config: SecretToolsConfig) =>
    Layer.effect(SecretTools, makeSecretTools(config))
}
