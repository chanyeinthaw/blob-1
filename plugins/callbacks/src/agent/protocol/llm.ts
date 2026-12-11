import { Schema } from 'effect'

export const LlmRole = Schema.Literals(['main', 'utility'])
export type LlmRole = typeof LlmRole.Type

export const UsageKind = Schema.Literals(['chat', 'task', 'utility', 'compaction'])
export type UsageKind = typeof UsageKind.Type

export const LlmImage = Schema.Struct({
  mime: Schema.String,
  data: Schema.String,
})
export type LlmImage = typeof LlmImage.Type

export const LlmSummaryMessage = Schema.Struct({
  type: Schema.Literal('summary'),
  text: Schema.String,
  firstKept: Schema.Natural,
  readFiles: Schema.Array(Schema.String),
  modifiedFiles: Schema.Array(Schema.String),
})
export type LlmSummaryMessage = typeof LlmSummaryMessage.Type

export const LlmUserMessage = Schema.Struct({
  type: Schema.Literal('user'),
  text: Schema.String,
})
export type LlmUserMessage = typeof LlmUserMessage.Type

export const LlmAssistantMessage = Schema.Struct({
  type: Schema.Literal('assistant'),
  text: Schema.String,
})
export type LlmAssistantMessage = typeof LlmAssistantMessage.Type

export const LlmToolCallMessage = Schema.Struct({
  type: Schema.Literal('tool-call'),
  id: Schema.String,
  name: Schema.String,
  arguments: Schema.String,
})
export type LlmToolCallMessage = typeof LlmToolCallMessage.Type

export const LlmToolResultMessage = Schema.Struct({
  type: Schema.Literal('tool-result'),
  id: Schema.String,
  name: Schema.String,
  content: Schema.String,
  images: Schema.Array(LlmImage),
})
export type LlmToolResultMessage = typeof LlmToolResultMessage.Type

export const LlmMessage = Schema.Union([
  LlmSummaryMessage,
  LlmUserMessage,
  LlmAssistantMessage,
  LlmToolCallMessage,
  LlmToolResultMessage,
])
export type LlmMessage = typeof LlmMessage.Type

export const CompletionTool = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  inputSchema: Schema.String,
})
export type CompletionTool = typeof CompletionTool.Type

export const CompletionRequest = Schema.Struct({
  system: Schema.String,
  messages: Schema.Array(LlmMessage),
  tools: Schema.Array(CompletionTool),
  cacheKey: Schema.optionalKey(Schema.String),
  kind: Schema.optionalKey(UsageKind),
})
export type CompletionRequest = typeof CompletionRequest.Type

export const Usage = Schema.Struct({
  input: Schema.Natural,
  output: Schema.Natural,
  cacheRead: Schema.Natural,
  cacheWrite: Schema.Natural,
  total: Schema.Natural,
})
export type Usage = typeof Usage.Type

export const CompletionToolCall = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  arguments: Schema.String,
})
export type CompletionToolCall = typeof CompletionToolCall.Type

export const CompletionResponse = Schema.Struct({
  text: Schema.String,
  toolCalls: Schema.Array(CompletionToolCall),
  usage: Schema.optionalKey(Usage),
})
export type CompletionResponse = typeof CompletionResponse.Type

export const LlmTextDeltaChunk = Schema.Struct({
  type: Schema.Literal('text-delta'),
  text: Schema.String,
})
export type LlmTextDeltaChunk = typeof LlmTextDeltaChunk.Type

export const LlmToolCallDeltaChunk = Schema.Struct({
  type: Schema.Literal('tool-call-delta'),
  index: Schema.Natural,
  id: Schema.optionalKey(Schema.String),
  name: Schema.optionalKey(Schema.String),
  argumentsDelta: Schema.String,
})
export type LlmToolCallDeltaChunk = typeof LlmToolCallDeltaChunk.Type

export const LlmDoneChunk = Schema.Struct({
  type: Schema.Literal('done'),
  response: CompletionResponse,
})
export type LlmDoneChunk = typeof LlmDoneChunk.Type

export const LlmCompletionChunk = Schema.Union([
  LlmTextDeltaChunk,
  LlmToolCallDeltaChunk,
  LlmDoneChunk,
])
export type LlmCompletionChunk = typeof LlmCompletionChunk.Type

export const DecisionCriterion = Schema.Struct({
  key: Schema.String,
  description: Schema.String,
})
export type DecisionCriterion = typeof DecisionCriterion.Type

export const DecisionRequest = Schema.Struct({
  state: Schema.String,
  instructions: Schema.String,
  criteria: Schema.NonEmptyArray(DecisionCriterion),
})
export type DecisionRequest = typeof DecisionRequest.Type

export const DecisionResponse = Schema.Struct({
  choice: Schema.String,
  probability: Schema.Finite,
  usage: Schema.optionalKey(Usage),
})
export type DecisionResponse = typeof DecisionResponse.Type
