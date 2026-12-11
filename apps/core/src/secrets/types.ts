import { Schema } from 'effect'

export const REQUEST_TTL_SECS = 600
export const MAX_LABEL_CHARS = 200
export const DEFAULT_FILE_TTL_MINUTES = 15
export const MAX_FILE_TTL_MINUTES = 60
export const DEFAULT_SHARE_TTL_MINUTES = 5
export const MAX_SHARE_TTL_MINUTES = 1440

export class SecretInputError extends Schema.TaggedError<
  SecretInputError,
  { readonly brand: unique symbol }
>()('SecretInputError', { message: Schema.String }) {}

export interface SecretInfo {
  readonly name: string
  readonly createdAt: number
  readonly updatedAt: number
}

export interface SecretRequest {
  readonly agentId: string
  readonly name: string
  readonly plugin: string | undefined
  readonly label: string | undefined
  readonly expiresAt: number
}

export interface RequestLink {
  readonly url: string
  readonly expiresAt: number
}

export interface FulfilledSecretRequest {
  readonly agentId: string
  readonly name: string
  readonly plugin: string | undefined
}

export interface CreatedShare {
  readonly id: string
  readonly expiresAt: number
}

export interface SecretShare {
  readonly agentId: string
  readonly name: string
  readonly label: string | undefined
  readonly expiresAt: number
}

export interface RevealedSecretShare {
  readonly agentId: string
  readonly name: string
  readonly value: string
}
