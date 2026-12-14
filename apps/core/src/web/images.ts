import { Effect, FileSystem, Path, Schema } from 'effect'
import { HttpServerRequest as Request, HttpServerResponse as Response } from 'effect/http'
import { SqlClient } from 'effect/sql'
import { ChatImage } from '@blob-1/contracts'
import { Settings, problem } from '../shared/services.ts'
import { slots } from '../models/models.ts'

const location = Effect.gen(function* () {
  return (yield* Path.Path).join((yield* Settings).dataDir, 'docs', 'images')
})
const decodeName = Schema.decodeUnknownEffect(ChatImage)
const upload = Effect.fn('Images.upload')(function* () {
  const bytes = new Uint8Array(yield* (yield* Request.HttpServerRequest).arrayBuffer)
  const image = new Bun.Image(bytes)
  const { width, height, format } = yield* Effect.tryPromise({
    try: () => image.metadata(),
    catch: () => problem('Invalid image'),
  })
  if (!['jpeg', 'png', 'webp', 'gif'].includes(format))
    return yield* problem('Use JPEG, PNG, WebP or GIF')
  const name =
    new Bun.CryptoHasher('sha256').update(bytes).digest('hex').slice(0, 16) + '.' + format
  const fs = yield* FileSystem.FileSystem
  const dir = yield* location
  yield* fs.makeDirectory(dir, { recursive: true, mode: 0o700 })
  const file = (yield* Path.Path).join(dir, name)
  const scale = Math.min(1, 1568 / Math.max(width, height))
  if ((scale < 1 || bytes.length > 2 ** 20) && width * height <= 2 ** 28) {
    const resized = yield* Effect.tryPromise({
      try: () =>
        image
          .resize(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)))
          .jpeg({ quality: 85 })
          .bytes(),
      catch: () => problem('Could not resize image'),
    })
    yield* fs.writeFile(file + '.jpg', resized, { mode: 0o600 })
  }
  yield* fs.writeFile(file, bytes, { mode: 0o600 })
  return Response.text(name)
})
export const imageRoute = Effect.fn('Images.route')(function* (path: string) {
  const req = yield* Request.HttpServerRequest
  if (path === '/api/images' && req.method === 'POST') return yield* upload()
  if (req.method !== 'GET') return Response.empty({ status: 405 })
  const name = yield* decodeName(path.slice('/api/images/'.length))
  const file = (yield* Path.Path).join(yield* location, name)
  return yield* Response.file(file, {
    contentType: 'image/' + name.split('.')[1],
    headers: { 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' },
  })
})
export const acceptsImages = Effect.gen(function* () {
  const { main } = yield* slots
  const sql = yield* SqlClient.SqlClient
  return (
    !!main &&
    !!(yield* sql`select 1 from model_images where provider=${main.provider} and model=${main.model}`)
      .length
  )
})
export const loadImages = Effect.fn('Images.load')(function* (names: readonly string[]) {
  const fs = yield* FileSystem.FileSystem
  const dir = yield* location
  const path = yield* Path.Path
  return yield* Effect.forEach(names, name =>
    Effect.gen(function* () {
      const file = path.join(dir, yield* decodeName(name))
      const optimized = yield* fs.exists(file + '.jpg')
      return {
        mime: optimized ? 'image/jpeg' : 'image/' + name.split('.')[1],
        data: yield* fs.readFile(optimized ? file + '.jpg' : file),
      }
    }),
  )
})
export const validateImages = Effect.fn('Images.validate')(function* (names: readonly string[]) {
  if (!names.length) return
  if (!(yield* acceptsImages))
    return yield* problem('Enable image input for the main model in Models first.')
  const fs = yield* FileSystem.FileSystem
  const dir = yield* location
  for (const name of names)
    if (!(yield* fs.exists((yield* Path.Path).join(dir, name))))
      return yield* problem('Image unavailable')
})
