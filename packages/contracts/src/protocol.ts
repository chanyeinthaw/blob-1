export * from './messenger.ts'
import { Schema } from 'effect'
import { chatRequests } from './chat.ts'
import { generalRequests } from './general.ts'
import { usageRequests } from './usage.ts'
import { scheduleRequests } from './schedules.ts'
import { skillRequests } from './skills.ts'
import { secretRequests } from './secrets.ts'
import { browserRequests } from './browser.ts'
import { machineRequests } from './machines.ts'
import { fileRequests } from './files.ts'
import { bridgeRequests } from './bridge.ts'
import { featureRequests } from './features.ts'
import { catchUpRequests } from './catchup.ts'
import { mcpRequests } from './mcp.ts'
import { modelRequests } from './models.ts'
import { backupRequests } from './backups.ts'
import { securityRequests } from './security.ts'
import { updateRequests } from './updates.ts'
import { telemetryRequests } from './telemetry.ts'

/**
 * What the server and its apps speak. The server says its number in `/api/session`, and an app that has another asks
 * for an update. Keep it equal to `PROTOCOL` in `apps/server/src/replies.blood`, where it says when to raise it.
 */
export const PROTOCOL = 8

export { OkReply, EmptyPayload } from './shared.ts'
export { Instructions, GeneralPayload } from './general.ts'
export {
  maxChatImages,
  ChatImage,
  WebAttachmentId,
  WebAttachment,
  ChatQuote,
  ChatMessage,
  ChatPage,
  ThreadPage,
  InboxItemKind,
  InboxItem,
  InboxPage,
  NotificationPreview,
  UnreadSummary,
  PushInactiveTimeout,
  PresenceState,
  PresenceFrame,
  PushStatus,
  RunningTask,
} from './chat.ts'
export {
  UsageKind,
  UsageTotals,
  UsageKindBucket,
  UsageModelBucket,
  UsageDayBucket,
  UsageSummary,
} from './usage.ts'
export {
  Weekday,
  ScheduleKind,
  ScheduleItem,
  WatchItem,
  CheckinConfig,
  ScheduleOccurrence,
  ScheduleOccurrenceCursor,
  ScheduleOccurrencesPage,
  ScheduleState,
} from './schedules.ts'
export {
  SkillMode,
  BotSkillMode,
  BotSkill,
  BotSkillDetail,
  SkillsPayload,
  GithubSkillPreview,
  GithubSkillsPreview,
} from './skills.ts'
export {
  SecretAsk,
  SecretCards,
  SecretItem,
  SecretOpenLink,
  SecretRequestLink,
  SecretShare,
  SecretsPayload,
} from './secrets.ts'
export { BrowserAsk, BrowserAsks, BrowserInstall, BrowserStatus } from './browser.ts'
export { BridgeAccount, BridgesStatus, DIRECT_CHANNEL } from './bridge.ts'
export { Machine, MachineAsk, MachinesPayload } from './machines.ts'
export { StoredFile, FileDetail, FileUse, FilesPage, UploadStep } from './files.ts'
export {
  CatchUpGroup,
  CatchUpItem,
  CatchUpMessage,
  CatchUpOverview,
  CatchUpSection,
  CatchUpVia,
} from './catchup.ts'
export {
  DiscordPerson,
  DiscordStatus,
  SlackApp,
  SlackStatus,
  SlackWorkspace,
  AttentionSettings,
  WatchLevel,
  Webhook,
} from './features.ts'
export { McpServerStatus, McpListPayload } from './mcp.ts'
export {
  Reasoning,
  Slot,
  DecisionSlot,
  ModelInfo,
  ProviderApi,
  ProviderModels,
  ModelsPayload,
  ProviderItem,
  ProvidersPayload,
} from './models.ts'
export {
  BackupConfigView,
  BackupStatusView,
  BackupsPayload,
  BackupRunReply,
  BackupObject,
} from './backups.ts'
export { AuthState, RekeyReply } from './security.ts'
export const requests = {
  ...chatRequests,
  ...generalRequests,
  ...usageRequests,
  ...scheduleRequests,
  ...skillRequests,
  ...secretRequests,
  ...featureRequests,
  ...bridgeRequests,
  ...catchUpRequests,
  ...mcpRequests,
  ...modelRequests,
  ...backupRequests,
  ...securityRequests,
  ...browserRequests,
  ...machineRequests,
  ...fileRequests,
  ...updateRequests,
  ...telemetryRequests,
} as const

export type RequestType = keyof typeof requests
export type RequestPayload<K extends RequestType> = (typeof requests)[K]['request']['Type']
export type ReplyPayload<K extends RequestType> = (typeof requests)[K]['reply']['Type']

export interface RequestFrame {
  readonly id: string
  readonly type: RequestType
  readonly payload: unknown
}

export const ReplyFrame = Schema.Union([
  Schema.Struct({
    id: Schema.String,
    ok: Schema.Literal(true),
    payload: Schema.Unknown,
  }),
  Schema.Struct({
    id: Schema.String,
    ok: Schema.Literal(false),
    error: Schema.String,
  }),
])
export type ReplyFrame = typeof ReplyFrame.Type

export const ChangeFrame = Schema.Struct({
  type: Schema.Literal('changed'),
  topic: Schema.String,
})
export type ChangeFrame = typeof ChangeFrame.Type
