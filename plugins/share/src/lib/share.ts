import { Clock, Context, Effect, Layer, Result, Schema, Semaphore } from 'effect'
import { HttpServerRequest, HttpServerResponse } from 'effect/http'

import type { AgentEnv } from '../agent/api.ts'
import { ToolContext } from '../agent/services/tools.ts'
import {
  contentTypeForPath,
  formatPublicUrl,
  normalizeFilename,
  parseRelativeSegments,
  parseShareId,
  randomId,
  sharedSnapshotName,
  snapshotDisplayName,
} from './names.ts'
import { openPinnedWorkspace, toWorkspaceFileError } from './workspace.ts'

const MAX_PUBLIC_FILE_BYTES = 25 * 1024 * 1024

export const SHARE_TOOL_DESCRIPTION =
  'Create a public link to a workspace file, so people can read long replies, reports or other generated files without chat length limits. Give path, an existing file in the workspace, or content, written under shares/ as Markdown unless filename has another extension. Pass id (a bare share id or existing /p/ URL) with path or content to update that publication in place, keeping the same URL, or pass id with remove true to unpublish it. Returns the public URL when creating or updating.'

export const ShareToolInput = Schema.Struct({
  path: Schema.optionalKey(
    Schema.String.annotate({
      description: 'Relative path to an existing file inside the workspace',
    }),
  ),
  content: Schema.optionalKey(
    Schema.String.annotate({
      description: 'File content to write into workspace/shares/ and publish',
    }),
  ),
  filename: Schema.optionalKey(
    Schema.String.annotate({
      description:
        'Optional filename when passing content (defaults to .md when no extension is given, e.g. report.md or chart.html)',
    }),
  ),
  id: Schema.optionalKey(
    Schema.String.annotate({
      description: 'Existing 22-character share id or /p/ URL to update or remove',
    }),
  ),
  remove: Schema.optionalKey(
    Schema.Boolean.annotate({
      description: 'With id, unpublish the share and delete its owned shares/ snapshot',
    }),
  ),
})
export type ShareToolInput = typeof ShareToolInput.Type

class ShareToolError extends Schema.TaggedError<
  ShareToolError,
  { readonly brand: unique symbol }
>()('ShareToolError', { message: Schema.String }) {}

const StoredShare = Schema.Struct({
  id: Schema.String,
  workspace: Schema.String,
  path: Schema.String,
  contentType: Schema.String,
  createdAt: Schema.Int,
  ownedSnapshot: Schema.Boolean,
})
type StoredShare = typeof StoredShare.Type

const SHARE_PREFIX = 'share/'
const textEncoder = new TextEncoder()

const shareKey = (id: string) => `${SHARE_PREFIX}${id}`
const toolError = (message: string) => new ShareToolError({ message })
const decodeStoredShare = Schema.decodeUnknownEffect(StoredShare)
const nowSeconds = Clock.currentTimeMillis.pipe(Effect.map(ms => Math.floor(ms / 1000)))
const trimTrailingSlashes = (url: string) => url.replace(/\/+$/u, '')

const workspaceCall = <A>(operation: () => Promise<A>) =>
  Effect.tryPromise({ try: operation, catch: toWorkspaceFileError })

const shareId = (raw: string) => {
  const parsed = parseShareId(raw)
  return parsed.ok ? Effect.succeed(parsed.id) : Effect.fail(toolError(parsed.message))
}

const relativeSegments = (raw: string) => {
  const parsed = parseRelativeSegments(raw)
  return parsed.ok ? Effect.succeed(parsed.segments) : Effect.fail(toolError(parsed.message))
}

const getEntry = Effect.fn('Share.getEntry')(function* (id: string) {
  const entry = yield* Agent.Kv.get(shareKey(id))
  if (entry === null) return undefined
  const share = yield* decodeStoredShare(entry.value)
  return { share, version: entry.version }
})

const cacheHeaders = { 'cache-control': 'no-cache' }

const statusResponse = (status: number) =>
  HttpServerResponse.empty({ status, headers: cacheHeaders })

const successHeaders = (contentType: string) => ({
  'content-type': contentType,
  'content-security-policy': 'sandbox allow-scripts',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-cache',
})

interface ShareService {
  readonly runTool: (input: ShareToolInput) => Effect.Effect<Schema.Json, Error, ToolContext>
}

export class Share extends Context.Service<Share, ShareService>()(
  '@blob-1/plugin-share/lib/share',
) {
  static readonly layer = Layer.effect(
    Share,
    Effect.gen(function* () {
      const agentContext = yield* Effect.context<AgentEnv>()
      const workspacePath = yield* Agent.Start.workspace
      const workspace = yield* Effect.tryPromise({
        try: () => openPinnedWorkspace(workspacePath),
        catch: cause => toolError(`cannot open workspace: ${toWorkspaceFileError(cause).message}`),
      })
      const updateLock = yield* Semaphore.make(1)

      const publicBaseUrl = Effect.gen(function* () {
        const publicUrl = yield* Agent.Start.publicUrl
        if (publicUrl === null) {
          return yield* toolError(
            'public URL is not configured; start agent serve with --public-url to share files',
          )
        }
        const routeBase = yield* Agent.Start.routeBase
        return {
          baseUrl: trimTrailingSlashes(publicUrl),
          routeBase: trimTrailingSlashes(routeBase),
        }
      })

      const removeSnapshot = (storedName: string) =>
        workspaceCall(() => workspace.removeSharedFile(storedName)).pipe(Effect.ignore)

      const pathTarget = Effect.fn('Share.pathTarget')(function* (
        rawPath: string,
        filename: string | undefined,
      ) {
        if (filename !== undefined) {
          return yield* toolError('filename can only be used with content, not path')
        }
        const segments = yield* relativeSegments(rawPath)
        const file = yield* workspaceCall(() => workspace.fileTarget(segments)).pipe(
          Effect.mapError(error => toolError(`cannot share '${rawPath}': ${error.message}`)),
        )
        if (file.size > MAX_PUBLIC_FILE_BYTES) {
          return yield* toolError(`file exceeds ${MAX_PUBLIC_FILE_BYTES / (1024 * 1024)} MiB limit`)
        }
        const displayName = segments.at(-1)
        if (displayName === undefined) return yield* toolError('path must name a file')
        return {
          relPath: segments.join('/'),
          displayName,
          ownedSnapshot: false,
          createdSnapshot: undefined,
        }
      })

      const contentTarget = Effect.fn('Share.contentTarget')(function* (
        id: string,
        content: string,
        filename: string | undefined,
        existing: StoredShare | undefined,
      ) {
        const bytes = textEncoder.encode(content)
        if (bytes.byteLength > MAX_PUBLIC_FILE_BYTES) {
          return yield* toolError(
            `content exceeds ${MAX_PUBLIC_FILE_BYTES / (1024 * 1024)} MiB limit`,
          )
        }

        let displayName: string
        if (filename !== undefined) {
          displayName = normalizeFilename(filename)
        } else if (existing !== undefined) {
          const previous =
            snapshotDisplayName(existing.path, id) ?? existing.path.split('/').at(-1) ?? 'share.md'
          displayName = normalizeFilename(previous)
        } else {
          displayName = normalizeFilename(undefined)
        }

        const storedName = `${id}--rev-${yield* randomId(8)}-${displayName}`
        yield* workspaceCall(() => workspace.createSharedFile(storedName, bytes)).pipe(
          Effect.mapError(error => toolError(error.message)),
        )
        return {
          relPath: `shares/${storedName}`,
          displayName,
          ownedSnapshot: true,
          createdSnapshot: storedName,
        }
      })

      const targetFor = (
        id: string,
        path: string | undefined,
        content: string | undefined,
        filename: string | undefined,
        existing: StoredShare | undefined,
      ) => {
        if (path !== undefined && content === undefined) return pathTarget(path, filename)
        if (path === undefined && content !== undefined) {
          return contentTarget(id, content, filename, existing)
        }
        if (path !== undefined && content !== undefined) {
          return Effect.fail(toolError('provide either path or content, not both'))
        }
        return Effect.fail(toolError('provide either path (existing file) or content'))
      }

      const serveRecord = Effect.fn('Share.serveRecord')(function* (
        initial: StoredShare,
        headOnly: boolean,
      ) {
        let record = initial
        for (let attempt = 0; attempt < 2; attempt += 1) {
          const parsed = parseRelativeSegments(record.path)
          if (!parsed.ok) return statusResponse(404)
          const opened = yield* workspaceCall(() => workspace.fileTarget(parsed.segments)).pipe(
            Effect.result,
          )

          if (Result.isSuccess(opened)) {
            const file = opened.success
            if (file.size > MAX_PUBLIC_FILE_BYTES) return statusResponse(413)
            const headers = successHeaders(record.contentType)
            if (headOnly) {
              return HttpServerResponse.empty({
                status: 200,
                headers: { ...headers, 'content-length': String(file.size) },
              })
            }
            return Agent.Http.file(file.path, { contentType: record.contentType, headers })
          }

          if (opened.failure.code !== 'ENOENT' || attempt === 1) return statusResponse(404)
          const reloaded = yield* getEntry(record.id).pipe(Effect.result)
          if (Result.isFailure(reloaded)) return statusResponse(500)
          const updated = reloaded.success
          if (
            updated === undefined ||
            updated.share.workspace !== workspace.canonicalId ||
            updated.share.path === record.path
          ) {
            return statusResponse(404)
          }
          record = updated.share
        }
        return statusResponse(404)
      })

      const serveShare = Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest
        const params = yield* Agent.Http.params
        const id = params.id
        if (id === undefined) return statusResponse(404)
        const loaded = yield* getEntry(id).pipe(Effect.result)
        if (Result.isFailure(loaded)) return statusResponse(500)
        const entry = loaded.success
        if (entry === undefined || entry.share.workspace !== workspace.canonicalId) {
          return statusResponse(404)
        }
        return yield* serveRecord(entry.share, request.method === 'HEAD')
      })

      const createShare = Effect.fn('Share.createShare')(function* (
        path: string | undefined,
        content: string | undefined,
        filename: string | undefined,
      ) {
        const { baseUrl, routeBase } = yield* publicBaseUrl
        const id = yield* randomId(22)
        const target = yield* targetFor(id, path, content, filename, undefined)
        const createdAt = yield* nowSeconds
        const share: StoredShare = {
          id,
          workspace: workspace.canonicalId,
          path: target.relPath,
          contentType: contentTypeForPath(target.relPath),
          createdAt,
          ownedSnapshot: target.ownedSnapshot,
        }
        const written = yield* Agent.Kv.set(shareKey(id), share, 0).pipe(Effect.result)
        if (Result.isFailure(written)) {
          if (target.createdSnapshot !== undefined) yield* removeSnapshot(target.createdSnapshot)
          return yield* written.failure
        }
        return formatPublicUrl(baseUrl, routeBase, id, target.displayName)
      })

      const updateShare = Effect.fn('Share.updateShare')(
        function* (
          id: string,
          path: string | undefined,
          content: string | undefined,
          filename: string | undefined,
        ) {
          const { baseUrl, routeBase } = yield* publicBaseUrl
          const existingEntry = yield* getEntry(id)
          if (
            existingEntry === undefined ||
            existingEntry.share.workspace !== workspace.canonicalId
          ) {
            return yield* toolError(`unknown share '${id}'`)
          }

          const target = yield* targetFor(id, path, content, filename, existingEntry.share)
          const updated: StoredShare = {
            ...existingEntry.share,
            path: target.relPath,
            contentType: contentTypeForPath(target.relPath),
            ownedSnapshot: target.ownedSnapshot,
          }
          const written = yield* Agent.Kv.set(shareKey(id), updated, existingEntry.version).pipe(
            Effect.result,
          )
          if (Result.isFailure(written)) {
            if (target.createdSnapshot !== undefined) yield* removeSnapshot(target.createdSnapshot)
            return yield* written.failure
          }

          if (existingEntry.share.ownedSnapshot && target.relPath !== existingEntry.share.path) {
            const old = sharedSnapshotName(existingEntry.share.path)
            if (old !== undefined) yield* removeSnapshot(old)
          }
          return formatPublicUrl(baseUrl, routeBase, id, target.displayName)
        },
        effect => updateLock.withPermits(1)(effect),
      )

      const removeShare = Effect.fn('Share.removeShare')(
        function* (id: string) {
          const entry = yield* getEntry(id)
          if (entry === undefined || entry.share.workspace !== workspace.canonicalId) {
            return yield* toolError(`unknown share '${id}'`)
          }
          yield* Agent.Kv.delete(shareKey(id))
          if (entry.share.ownedSnapshot) {
            const storedName = sharedSnapshotName(entry.share.path)
            if (storedName !== undefined) yield* removeSnapshot(storedName)
          }
          return `removed share ${id}`
        },
        effect => updateLock.withPermits(1)(effect),
      )

      const runTool = Effect.fn('Share.runTool')(function* (input: ShareToolInput) {
        const context = yield* ToolContext
        if (context.origin !== 'web') {
          return yield* toolError('share mutations can only be invoked from web chat')
        }
        if (input.remove === true) {
          if (input.id === undefined) return yield* toolError('id is required to remove a share')
          if (
            input.path !== undefined ||
            input.content !== undefined ||
            input.filename !== undefined
          ) {
            return yield* toolError('remove cannot be combined with path, content, or filename')
          }
          const id = yield* shareId(input.id)
          return yield* removeShare(id)
        }

        if (input.id !== undefined) {
          const id = yield* shareId(input.id)
          return yield* updateShare(id, input.path, input.content, input.filename)
        }
        return yield* createShare(input.path, input.content, input.filename)
      })

      for (const method of ['GET', 'HEAD']) {
        for (const path of ['/p/:id', '/p/:id/*']) {
          yield* Agent.Http.route(method, path, serveShare, { auth: 'public' })
        }
      }

      return Share.of({
        runTool: Effect.fn('Share.runTool')(input =>
          runTool(input).pipe(Effect.provide(agentContext)),
        ),
      })
    }),
  )
}
