import { SecureRandom } from 'effect/crypto'
import { Effect, FileSystem, Layer, Path, Schema } from 'effect'
import { Base64 } from 'effect/encoding'
import { BunServices } from '@effect/platform-bun'
import { Extension, extensionError, http, serve, tool } from '@blob-1/extensions/sdk'

const limit = 25 * 1024 * 1024
const publication = Schema.Struct({ name: Schema.String, data: Schema.String })
const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(publication))
const input = Schema.Struct({
  id: Schema.optional(Schema.String),
  remove: Schema.optional(Schema.Boolean),
  path: Schema.optional(Schema.String),
  content: Schema.optional(Schema.String),
  filename: Schema.optional(Schema.String),
})
const key = (id: string) => 'publication:' + id
const valid = (id: string) => /^[a-f0-9-]{36}$/.test(id)
const read = Effect.fn('Share.read')(function* (file: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const workspace = (yield* Extension).welcome.workspace
  if (!workspace) return yield* extensionError('Workspace unavailable')
  const root = yield* fs.realPath(workspace)
  const target = yield* fs.realPath(path.resolve(root, file))
  if (!target.startsWith(root + path.sep)) return yield* extensionError('Choose a workspace file')
  const stat = yield* fs.stat(target)
  if (stat.type !== 'File' || Number(stat.size) > limit)
    return yield* extensionError('Choose a regular file up to 25 MiB')
  return yield* fs.readFile(target)
})
const publicationData = Effect.fn('Share.data')(function* (p: typeof input.Type) {
  if ((p.path === undefined) === (p.content === undefined))
    return yield* extensionError('Provide exactly one of path or content')
  const data = p.path !== undefined ? yield* read(p.path) : new TextEncoder().encode(p.content)
  if (data.length > limit) return yield* extensionError('Maximum size is 25 MiB')
  const name = (p.filename || p.path?.split('/').at(-1) || 'report.md')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .slice(0, 160)
  return { name, data }
})
const publish = Effect.fn('Share.publish')(function* (p: typeof input.Type) {
  const { kv, welcome } = yield* Extension
  const id = p.id?.split('/').at(-1) ?? (yield* (yield* SecureRandom.SecureRandom).uuidV4())
  if (!valid(id)) return yield* extensionError('Invalid share ID')
  if (p.remove) {
    if (!p.id) return yield* extensionError('Supply an existing share ID')
    return { removed: yield* kv.delete(key(id)) }
  }
  if (!welcome.public_url) return yield* extensionError('Set --public-url to create public links')
  if (p.id && !(yield* kv.get(key(id)))) return yield* extensionError('Unknown publication')
  const { name, data } = yield* publicationData(p)
  yield* kv.set(key(id), { name, data: Base64.encode(data) })
  return { id, url: welcome.public_url + '/e/' + welcome.extension_id + '/' + id }
})
const download = http(req =>
  Effect.gen(function* () {
    if (req.method !== 'GET' && req.method !== 'HEAD') return { status: 405 }
    const id = req.path.slice(1)
    const raw = valid(id) ? yield* (yield* Extension).kv.get(key(id)) : null
    if (!raw) return { status: 404 }
    const { name, data } = yield* decode(raw)
    const text = /\.(txt|md|csv|json|log)$/i.test(name)
    return {
      status: 200,
      headers: {
        'content-type': text ? 'text/plain; charset=utf-8' : 'application/octet-stream',
        'content-disposition': (text ? 'inline' : 'attachment') + '; filename="' + name + '"',
        'content-security-policy': "default-src 'none'; sandbox",
        'x-content-type-options': 'nosniff',
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
      },
      body: req.method === 'HEAD' ? '' : yield* Effect.fromResult(Base64.decode(data)),
    }
  }),
)
void Effect.runPromise(
  serve({
    httpEnabled: true,
    http: download,
    tools: [
      tool({
        name: 'publish',
        scope: 'task',
        description:
          'Publish a workspace file or supplied content (25 MiB max) at a public URL. Pass id or the URL to replace it, or remove=true to revoke it. Never publish secrets.',
        input,
        handler: publish,
      }),
    ],
  }).pipe(Effect.provide(Layer.merge(BunServices.layer, SecureRandom.layerWebCrypto))),
)
