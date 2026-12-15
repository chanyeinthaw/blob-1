import { Effect, FileSystem, Path, Schema } from 'effect'
import { Base64 } from 'effect/encoding'
import type { MessengerPlace } from '@blob-1/contracts'
import { Settings, problem } from '@blob-1/shared'
import { expandShares } from '@blob-1/secrets'
import { str } from '@blob-1/shared/arguments'
import { extensionLookup } from './lookup.ts'
import type { Target } from './routing.ts'
import type { Messenger, SendContext, Transport } from './registry.ts'

const maxSendFiles = 10
const maxFileBytes = 10 * 1024 * 1024
const maxTotalBytes = 25 * 1024 * 1024
const decodeStringArray = Schema.decodeUnknownEffect(Schema.Array(Schema.NonEmptyString))

const readOutboundFiles = Effect.fn('Messenger.readFiles')(function* (paths: readonly string[]) {
  if (!paths.length) return []
  if (paths.length > maxSendFiles)
    return yield* problem('At most ' + maxSendFiles + ' files can be attached per send')
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const workspace = yield* fs.realPath((yield* Settings).workspace)
  const prefix = workspace.endsWith(path.sep) ? workspace : workspace + path.sep
  const files: { name: string; data_base64: string }[] = []
  let total = 0
  for (const raw of paths) {
    const candidate = path.resolve(workspace, raw)
    const resolved = yield* fs
      .realPath(candidate)
      .pipe(Effect.mapError(() => problem('Cannot attach file: ' + raw)))
    if (resolved !== workspace && !resolved.startsWith(prefix))
      return yield* problem('File path must stay within workspace: ' + raw)
    const info = yield* fs
      .stat(resolved)
      .pipe(Effect.mapError(() => problem('Cannot stat file: ' + raw)))
    if (info.type !== 'File') return yield* problem('Attachment must be a regular file: ' + raw)
    const size = Number(info.size)
    if (size > maxFileBytes) return yield* problem('File exceeds 10 MiB limit: ' + raw)
    total += size
    if (total > maxTotalBytes) return yield* problem('Total attachments exceed 25 MiB limit')
    const data = yield* fs
      .readFile(resolved)
      .pipe(Effect.mapError(() => problem('Cannot read file: ' + raw)))
    files.push({ name: path.basename(resolved), data_base64: Base64.encode(data) })
  }
  return files
})

const validateOutbound = Effect.fn('Messenger.validateOutbound')(function* (
  target: Target,
  p: Schema.JsonObject,
  text: string,
  filePaths: readonly string[],
) {
  if (target.original && !target.original.message)
    return yield* problem('Missing original message ID')
  if (p.ui !== undefined) return yield* problem('UI is supported in web chat only')
  if (!text.trim() && !filePaths.length)
    return yield* problem('Supply message text or files to attach')
  if (!target.place.dm && text.includes('[share:'))
    return yield* problem('Share secrets only in a DM or web chat')
})

const emptyStrings: readonly string[] = []

const decodeOptionalStrings = (value: Schema.Json | undefined, label: string) =>
  value === undefined
    ? Effect.succeed(emptyStrings)
    : decodeStringArray(value).pipe(
        Effect.mapError(e => problem('Invalid ' + label + ': ' + e.message)),
      )

const buildSendFrame = (
  target: Target,
  text: string,
  context: SendContext,
  mention: readonly string[],
  files: readonly { name: string; data_base64: string }[],
) => {
  const base = {
    type: 'messenger.send',
    place: target.place,
    text,
    reply: target.original?.message ?? null,
    inline: target.original?.inline === true,
    first: context.first,
    thread: context.thread,
    mention: [...mention],
    files: [...files],
  }
  return target.original?.author.id
    ? ({ ...base, author: target.original.author.id } satisfies Schema.JsonObject)
    : (base satisfies Schema.JsonObject)
}

export const extensionMessenger = Effect.gen(function* () {
  const services =
    yield* Effect.context<
      Effect.Services<
        | ReturnType<typeof expandShares>
        | ReturnType<typeof readOutboundFiles>
        | ReturnType<ReturnType<typeof extensionLookup>>
      >
    >()
  const bind = Effect.provideContext(services)
  return (id: string, origins: readonly string[], request: Transport) => {
    const send = Effect.fn('ExtensionMessenger.send')(function* (
      target: Target,
      p: Schema.JsonObject,
      context: SendContext,
    ) {
      const text = str(p, 'text')
      const mention = yield* decodeOptionalStrings(p.mention, 'mention')
      const filePaths = yield* decodeOptionalStrings(p.files, 'files')
      yield* validateOutbound(target, p, text, filePaths)
      const files = yield* readOutboundFiles(filePaths)
      const body = text ? yield* expandShares(text) : ''
      yield* request(buildSendFrame(target, body, context, mention, files))
      return 'Sent via ' + id
    })
    const typing = Effect.fn('ExtensionMessenger.typing')(function* (
      place: typeof MessengerPlace.Type,
    ) {
      yield* request({ type: 'messenger.typing', place }).pipe(Effect.asVoid)
    })
    const lookup = extensionLookup(id, request)
    return {
      id,
      origins,
      send: (target, p, context) =>
        send(target, p, context).pipe(
          bind,
          Effect.mapError(e => problem(e.message)),
        ),
      typing: place =>
        typing(place).pipe(
          bind,
          Effect.mapError(e => problem(e.message)),
        ),
      lookup: (...args) =>
        lookup(...args).pipe(
          bind,
          Effect.mapError(e => problem(e.message)),
        ),
    } satisfies Messenger
  }
})
