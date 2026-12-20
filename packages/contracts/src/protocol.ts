export * from './messenger.ts'
import { Schema } from 'effect'
import { miniAppRequests } from './miniApps.ts'
import { chatRequests } from './chat.ts'
import { generalRequests } from './general.ts'
import { usageRequests } from './usage.ts'
import { scheduleRequests } from './schedules.ts'
import { skillRequests } from './skills.ts'
import { secretRequests } from './secrets.ts'
import { extensionRequests } from './extensions.ts'
import { mcpRequests } from './mcp.ts'
import { modelRequests } from './models.ts'
import { backupRequests } from './backups.ts'
import { securityRequests } from './security.ts'

export { OkReply, EmptyPayload } from './shared.ts'
export { Instructions, GeneralPayload } from './general.ts'
export { MiniAppPage, MiniApp, MiniAppSurface, MiniAppCall } from './miniApps.ts'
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
  ChatSurface,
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
export { SecretItem, SecretsPayload, SecretRequestLink } from './secrets.ts'
export {
  ExtensionKind,
  ExtensionOrigin,
  ExtensionState,
  ExtensionItem,
  ExtensionsPayload,
  ExtensionRegisterReply,
  ExtensionLogsReply,
  ExtensionTokenReply,
  ExtensionCloneReply,
} from './extensions.ts'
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
export {
  DESKTOP_BRIDGE_VERSION,
  WEB_PROTOCOL_VERSION,
  WEB_BUNDLE_MANIFEST_FILE,
  WebBundleFile,
  WebBundleManifest,
  DesktopWebUpdateState,
} from './desktop.ts'
export type {
  BlobDesktopBridge,
  DesktopConnectResult,
  DesktopNotificationInput,
} from './desktop.ts'

export const requests = {
  ...chatRequests,
  ...miniAppRequests,
  ...generalRequests,
  ...usageRequests,
  ...scheduleRequests,
  ...skillRequests,
  ...secretRequests,
  ...extensionRequests,
  ...mcpRequests,
  ...modelRequests,
  ...backupRequests,
  ...securityRequests,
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
