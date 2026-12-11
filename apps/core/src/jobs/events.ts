import { Context, Effect, Schema } from 'effect'

export type JobEvent =
  | Readonly<{
      agentId: string
      jobId: string
      kind: 'line'
      text: string
    }>
  | Readonly<{
      agentId: string
      jobId: string
      kind: 'exit'
      text: string
      code: number | null
    }>

export class JobEventEmitError extends Schema.TaggedError<
  JobEventEmitError,
  { readonly brand: unique symbol }
>()('JobEventEmitError', { message: Schema.String }) {}

export interface JobEventsService {
  readonly emit: (event: JobEvent) => Effect.Effect<void, JobEventEmitError>
}

export class JobEvents extends Context.Service<JobEvents, JobEventsService>()(
  '@blob-1/core/jobs/events/JobEvents',
) {}
