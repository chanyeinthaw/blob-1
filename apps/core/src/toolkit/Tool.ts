import { Context, Schema, type Effect } from 'effect'

import type { Image, ToolSpec } from '../models/index.ts'

type ToolScope = 'chat' | 'task'

export type TurnOrigin = 'web' | 'messenger' | 'schedule' | 'event' | 'task'

export interface ToolContext {
  readonly agentId: string
  readonly scope: ToolScope
  readonly origin: TurnOrigin
  readonly sessionId?: string
  readonly workspace: string
}

export interface ToolOutput {
  readonly content: string
  readonly images?: ReadonlyArray<Image>
}

export class ToolError extends Schema.TaggedError<ToolError, { readonly brand: unique symbol }>()(
  'ToolError',
  { message: Schema.String },
) {}

export interface Tool {
  readonly spec: ToolSpec
  readonly scopes: ReadonlyArray<ToolScope>
  readonly available?: (context: ToolContext) => boolean
  readonly run: (args: string, context: ToolContext) => Effect.Effect<ToolOutput, ToolError>
}

export interface ToolkitService {
  readonly tools: (context: ToolContext) => Effect.Effect<ReadonlyArray<Tool>>
}

export class Toolkit extends Context.Service<Toolkit, ToolkitService>()(
  '@blob-1/core/toolkit/Tool/Toolkit',
) {}
