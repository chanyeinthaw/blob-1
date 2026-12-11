import { Effect, Schema } from 'effect'

class PublicUrlError extends Schema.TaggedError<
  PublicUrlError,
  { readonly brand: unique symbol }
>()('PublicUrlError', { message: Schema.String }) {}

export const parsePublicUrl = Effect.fnUntraced(function* (raw: string) {
  const url = yield* Effect.try({
    try: () => new URL(raw),
    catch: () => new PublicUrlError({ message: `--public-url '${raw}' is not a valid URL` }),
  })
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.hostname === '') {
    return yield* new PublicUrlError({
      message: '--public-url must be an absolute http(s) URL',
    })
  }
  if (url.pathname !== '/' || url.search !== '' || url.hash !== '') {
    return yield* new PublicUrlError({
      message: '--public-url must not have a path, query or fragment',
    })
  }
  return url
})

export const publicUrlText = (url: URL) => url.toString().replace(/\/+$/, '')
