import { ApiError } from '@blob-1/client/api'
import { UploadStep, type WebAttachment } from '@blob-1/contracts'
import { Effect, Schema } from 'effect'
import { HttpClient, HttpClientRequest } from 'effect/http'

const PIECE = 4 * 1024 * 1024
export const LARGEST_FILE = 1024 * 1024 * 1024

const decodeStep = Schema.decodeUnknownEffect(Schema.fromJsonString(UploadStep))
const decodeProblem = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ error: Schema.String })),
)

const sendPiece = Effect.fn('Files.sendPiece')(function* (file: File, upload: string, at: number) {
  const http = yield* HttpClient.HttpClient
  const failed = () => new ApiError({ message: `Could not upload ${file.name}` })
  const bytes = yield* Effect.tryPromise({
    try: () =>
      file
        .slice(at, at + PIECE)
        .arrayBuffer()
        .then(buffer => new Uint8Array(buffer)),
    catch: failed,
  })
  const query = new URLSearchParams({
    upload,
    name: file.name,
    size: String(file.size),
    at: String(at),
  })
  const response = yield* http
    .execute(
      HttpClientRequest.post(`/api/files?${query.toString()}`).pipe(
        HttpClientRequest.bodyUint8Array(bytes, 'application/octet-stream'),
      ),
    )
    .pipe(Effect.mapError(failed), Effect.retry({ times: 2 }))
  const text = yield* response.text.pipe(Effect.mapError(failed))
  if (response.status < 200 || response.status >= 300) {
    const problem = yield* decodeProblem(text).pipe(Effect.mapError(failed))
    return yield* new ApiError({ message: problem.error })
  }
  return yield* decodeStep(text).pipe(Effect.mapError(failed))
})

/** Uploads a file piece by piece. `onStep` hears how many bytes have arrived. */
export const uploadFile = Effect.fn('Files.upload')(function* (
  file: File,
  onStep: (at: number) => Effect.Effect<void>,
) {
  if (file.size > LARGEST_FILE) {
    return yield* new ApiError({ message: `${file.name} is larger than 1 GB` })
  }
  let upload = ''
  let at = 0
  let done: WebAttachment | undefined
  while (done === undefined) {
    const step: UploadStep = yield* sendPiece(file, upload, at)
    upload = step.upload
    at = step.at
    done = step.file
    yield* onStep(at)
  }
  return done
})
