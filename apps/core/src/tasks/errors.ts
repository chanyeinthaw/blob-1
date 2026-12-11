import { Schema } from 'effect'
export class TaskCompactionError extends Schema.TaggedError<
  TaskCompactionError,
  { readonly brand: unique symbol }
>()('TaskCompactionError', { message: Schema.String }) {}
