import { Schema } from 'effect'

export class StoreError extends Schema.TaggedError<StoreError, { readonly brand: unique symbol }>()(
  'StoreError',
  {
    operation: Schema.String,
    message: Schema.String,
    cause: Schema.Unknown,
  },
) {}

export const storeError = (operation: string) => (cause: unknown) =>
  new StoreError({
    operation,
    message: cause instanceof Error ? cause.message : String(cause),
    cause,
  })
