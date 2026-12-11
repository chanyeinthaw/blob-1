import { Effect, Path } from 'effect'
import { HttpServerResponse } from 'effect/http'

const immutableAsset = (path: string) => path.startsWith('assets/')

const safePath = (pathname: string) => {
  let decoded: string
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    return undefined
  }
  const path = decoded.replace(/^\/+/, '')
  if (path.split('/').some(segment => segment === '..' || segment.includes('\0'))) return undefined
  return path
}

const fileResponse = (path: string, diskPath: string, immutable: boolean) => {
  const file = Bun.file(diskPath)
  const headers = new Headers({ 'content-type': file.type || 'application/octet-stream' })
  if (immutable) headers.set('cache-control', 'public, max-age=31536000, immutable')
  return new Response(file, { headers })
}

export const staticFile = Effect.fn('staticFile')(function* (distDir: string, pathname: string) {
  const pathService = yield* Path.Path
  const path = safePath(pathname)
  if (path === undefined) return HttpServerResponse.empty({ status: 400 })
  const diskPath = pathService.join(distDir, path)
  const file = Bun.file(diskPath)
  if (path !== '' && (yield* Effect.promise(() => file.exists()))) {
    return HttpServerResponse.fromWeb(fileResponse(path, diskPath, immutableAsset(path)))
  }
  const indexPath = pathService.join(distDir, 'index.html')
  if (!(yield* Effect.promise(() => Bun.file(indexPath).exists()))) {
    return HttpServerResponse.empty({ status: 404 })
  }
  return HttpServerResponse.fromWeb(fileResponse('index.html', indexPath, false))
})
