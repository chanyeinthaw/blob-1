import type { LlmClient, Message } from '../models/index.ts'
import type { TurnOrigin } from '../toolkit/Tool.ts'
export interface SkillCatalogEntry {
  readonly name: string
  readonly description: string
  readonly location: string
}
export interface McpServerDescription {
  readonly id: string
  readonly description: string
}
export interface TaskSessionUsage {
  readonly tokens: number
  readonly viewBoundary: number
}
export interface TaskSession {
  readonly id: string
  readonly messages: ReadonlyArray<Message>
  readonly usage: TaskSessionUsage | undefined
}
export interface TaskChoice {
  readonly provider: string
  readonly model: string
  readonly reasoning: string
}
export type TaskStep =
  | Readonly<{ type: 'model' }>
  | Readonly<{ type: 'tool'; name: string }>
  | Readonly<{ type: 'idle' }>
export interface CompactionOptions {
  readonly contextWindow?: number
  readonly summarizerWindow?: number
  readonly reserveTokens?: number
  readonly keepRecentTokens?: number
}
interface TaskSummarizer {
  readonly llm: LlmClient
  readonly contextWindow?: number
}
export interface TaskSteering {
  readonly text: string
  readonly origin: TurnOrigin
}
export interface TaskRunOptions {
  readonly llm: LlmClient
  readonly origin: TurnOrigin
  readonly images?: boolean
  readonly compaction?: CompactionOptions
  readonly skills?: ReadonlyArray<SkillCatalogEntry>
  readonly mcpServers?: ReadonlyArray<McpServerDescription>
  readonly resolveSummarizer?: () => TaskSummarizer | undefined
  readonly onStep?: (step: TaskStep) => void
}
