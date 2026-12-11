import { Schema } from 'effect'
import type { Effect } from 'effect'

import type {
  ChannelInfo,
  Fetched,
  MessengerResolveReply,
  Outbound,
  Person,
  Place,
  Reaction,
  Scope,
  Sent,
} from '@blob-1/plugin-protocol'

class MessengerUnsupportedError extends Schema.TaggedError<
  MessengerUnsupportedError,
  { readonly brand: unique symbol }
>()('MessengerUnsupportedError', { message: Schema.String }) {}

class MessengerBackendError extends Schema.TaggedError<
  MessengerBackendError,
  { readonly brand: unique symbol }
>()('MessengerBackendError', { message: Schema.String }) {}

type MessengerFailure = MessengerUnsupportedError | MessengerBackendError

export const unsupported = (message: string) => new MessengerUnsupportedError({ message })

export const backend = (cause: unknown) =>
  new MessengerBackendError({
    message: cause instanceof Error ? cause.message : String(cause),
  })

export interface Messenger {
  readonly send: (outbound: Outbound) => Effect.Effect<Sent, MessengerFailure>
  readonly react: (
    place: Place,
    message: string,
    reaction: Reaction,
    remove: boolean,
  ) => Effect.Effect<void, MessengerFailure>
  readonly renameThread: (place: Place, name: string) => Effect.Effect<void, MessengerFailure>
  readonly typing: (place: Place) => Effect.Effect<void, MessengerFailure>
  readonly direct: (person: string) => Effect.Effect<Place, MessengerFailure>
  readonly resolve: (
    link: string,
  ) => Effect.Effect<MessengerResolveReply | undefined, MessengerFailure>
  readonly resolveThread?: (place: Place) => Effect.Effect<Place | undefined, MessengerFailure>
  readonly message: (place: Place, id: string) => Effect.Effect<Fetched, MessengerFailure>
  readonly history: (
    place: Place,
    before: string | undefined,
    limit: number,
  ) => Effect.Effect<ReadonlyArray<Fetched>, MessengerFailure>
  readonly search: (
    scope: Scope,
    query: string,
    limit: number,
  ) => Effect.Effect<ReadonlyArray<Fetched>, MessengerFailure>
  readonly participants: (
    scope: Scope,
    query: string | undefined,
  ) => Effect.Effect<ReadonlyArray<Person>, MessengerFailure>
  readonly channels: (
    server: string | undefined,
    query: string | undefined,
  ) => Effect.Effect<ReadonlyArray<ChannelInfo>, MessengerFailure>
}

export class MessengersError extends Schema.TaggedError<
  MessengersError,
  { readonly brand: unique symbol }
>()('MessengersError', { message: Schema.String }) {}

export type MessengersFailure = MessengersError | MessengerFailure
