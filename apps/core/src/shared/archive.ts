import { Effect, Stream } from 'effect'
import { Tar } from 'effect/encoding'
import { problem } from './services.ts'

export interface Asset {
  path: string
  content: Uint8Array
  mode: number
}
export const safePath = (path: string) =>
  path.length > 0 && path.split('/').every(s => s && s !== '.' && s !== '..')
export const unpack = Effect.fn('archive.unpack')(function* (
  data: Uint8Array,
  keep: (path: string) => boolean,
  limit = Infinity,
) {
  let size = 0
  const files: Asset[] = []
  const stream = Stream.make(Uint8Array.from(data)).pipe(Stream.toReadableStream)
  yield* Stream.fromReadableStream({
    evaluate: () => stream.pipeThrough(new DecompressionStream('gzip')),
    onError: () => problem('Invalid gzip stream'),
  }).pipe(
    Stream.pipeThroughChannel(Tar.decode()),
    Stream.runForEach(entry =>
      Effect.gen(function* () {
        const { path, mode, type } = entry.header
        if (type !== 'File' || !keep(path)) return
        if (!safePath(path)) return yield* problem('Invalid archive path')
        size += entry.header.size
        if (size > limit) return yield* problem('Archive exceeds size limit')
        files.push({
          path,
          mode: mode & 0o777,
          content: Buffer.concat(yield* Stream.runCollect(entry.body)),
        })
      }),
    ),
  )
  return files
})
