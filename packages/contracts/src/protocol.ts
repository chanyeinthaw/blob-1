import { Predicate, Schema } from 'effect'
import { Rpc, RpcGroup } from 'effect/rpc'

const EmptyPayload = Schema.Struct({}).pipe(
  Schema.refine((value): value is object => Predicate.isObject(value)),
)

export const AgentSummary = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  enabled: Schema.Boolean,
  isDefault: Schema.Boolean,
  createdAt: Schema.Finite,
  avatarAt: Schema.NullOr(Schema.Finite),
  mainModel: Schema.NullOr(Schema.String),
  busy: Schema.Boolean,
})
export type AgentSummary = typeof AgentSummary.Type

export const ProviderApi = Schema.Literals(['responses', 'completions', 'opencode-go', 'decision'])
export type ProviderApi = typeof ProviderApi.Type

export const Provider = Schema.Struct({
  id: Schema.String,
  api: ProviderApi,
  baseUrl: Schema.String,
  apiKey: Schema.Literals(['set', 'missing']),
  modelCount: Schema.Finite,
})
export type Provider = typeof Provider.Type

export const Reasoning = Schema.Literals(['off', 'low', 'medium', 'high', 'xhigh', 'max'])
export type Reasoning = typeof Reasoning.Type

export const Slot = Schema.Struct({
  provider: Schema.String,
  model: Schema.String,
  reasoning: Reasoning,
})
export type Slot = typeof Slot.Type

export const DecisionSlot = Schema.Struct({
  provider: Schema.String,
  model: Schema.String,
})
export type DecisionSlot = typeof DecisionSlot.Type

export const ModelInfo = Schema.Struct({
  id: Schema.String,
  context: Schema.NullOr(Schema.Finite),
  limit: Schema.NullOr(Schema.Finite),
  images: Schema.Boolean,
  enabled: Schema.Boolean,
})
export type ModelInfo = typeof ModelInfo.Type

export const ProviderModels = Schema.Struct({
  id: Schema.String,
  api: ProviderApi,
  models: Schema.Array(ModelInfo),
})
export type ProviderModels = typeof ProviderModels.Type

export const ModelCatalog = Schema.Struct({
  providers: Schema.Array(ProviderModels),
})
export type ModelCatalog = typeof ModelCatalog.Type

export const AgentModels = Schema.Struct({
  agentId: Schema.String,
  main: Schema.NullOr(Slot),
  compaction: Schema.NullOr(Slot),
  utility: Schema.NullOr(Slot),
  decision: Schema.NullOr(DecisionSlot),
})
export type AgentModels = typeof AgentModels.Type

export const Instructions = Schema.Struct({
  text: Schema.String,
  isDefault: Schema.Boolean,
})
export type Instructions = typeof Instructions.Type

export const GeneralSettings = Schema.Struct({
  hasUtilityModel: Schema.Boolean,
  webHome: Schema.Boolean,
})
export type GeneralSettings = typeof GeneralSettings.Type

export const UsageKind = Schema.Literals(['chat', 'task', 'utility', 'compaction'])
export type UsageKind = typeof UsageKind.Type

export const UsageTotals = Schema.Struct({
  calls: Schema.Finite,
  inputTokens: Schema.Finite,
  cachedTokens: Schema.Finite,
  outputTokens: Schema.Finite,
})
export type UsageTotals = typeof UsageTotals.Type

export const UsageKindBucket = Schema.Struct({
  kind: UsageKind,
  calls: Schema.Finite,
  inputTokens: Schema.Finite,
  cachedTokens: Schema.Finite,
  outputTokens: Schema.Finite,
})
export type UsageKindBucket = typeof UsageKindBucket.Type

export const UsageModelBucket = Schema.Struct({
  provider: Schema.String,
  model: Schema.String,
  calls: Schema.Finite,
  inputTokens: Schema.Finite,
  cachedTokens: Schema.Finite,
  outputTokens: Schema.Finite,
})
export type UsageModelBucket = typeof UsageModelBucket.Type

export const UsageDayBucket = Schema.Struct({
  day: Schema.String,
  calls: Schema.Finite,
  inputTokens: Schema.Finite,
  cachedTokens: Schema.Finite,
  outputTokens: Schema.Finite,
})
export type UsageDayBucket = typeof UsageDayBucket.Type

export const UsageSummary = Schema.Struct({
  days: Schema.Finite,
  totals: UsageTotals,
  byKind: Schema.Array(UsageKindBucket),
  byModel: Schema.Array(UsageModelBucket),
  daily: Schema.Array(UsageDayBucket),
})
export type UsageSummary = typeof UsageSummary.Type

export const Secret = Schema.Struct({
  name: Schema.String,
  createdAt: Schema.Finite,
  updatedAt: Schema.Finite,
})
export type Secret = typeof Secret.Type

export const SecretsPayload = Schema.Struct({
  publicUrl: Schema.NullOr(Schema.String),
  secrets: Schema.Array(Secret),
})
export type SecretsPayload = typeof SecretsPayload.Type

export const SecretRequestLink = Schema.Struct({
  url: Schema.String,
  expiresAt: Schema.Finite,
})
export type SecretRequestLink = typeof SecretRequestLink.Type

export const Weekday = Schema.Literals(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'])
export type Weekday = typeof Weekday.Type

export const ScheduleKind = Schema.Literals(['at', 'cron'])
export type ScheduleKind = typeof ScheduleKind.Type

export const ScheduleItem = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  kind: ScheduleKind,
  when: Schema.String,
  timezone: Schema.String,
  nextDue: Schema.Finite,
  target: Schema.NullOr(Schema.String),
})
export type ScheduleItem = typeof ScheduleItem.Type

export const CheckinConfig = Schema.Struct({
  every: Schema.Finite,
  days: Schema.Array(Weekday),
  startHour: Schema.Finite,
  endHour: Schema.Finite,
  discordInbox: Schema.Boolean,
})
export type CheckinConfig = typeof CheckinConfig.Type

export const WatchItem = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  until: Schema.NullOr(Schema.Finite),
  target: Schema.NullOr(Schema.String),
})
export type WatchItem = typeof WatchItem.Type

export const ScheduleOccurrence = Schema.Struct({
  scheduleId: Schema.String,
  at: Schema.Finite,
})
export type ScheduleOccurrence = typeof ScheduleOccurrence.Type

export const ScheduleOccurrenceCursor = Schema.Struct({
  at: Schema.Finite,
  scheduleId: Schema.String,
})
export type ScheduleOccurrenceCursor = typeof ScheduleOccurrenceCursor.Type

export const ScheduleOccurrencesPage = Schema.Struct({
  occurrences: Schema.Array(ScheduleOccurrence),
  nextCursor: Schema.NullOr(ScheduleOccurrenceCursor),
})
export type ScheduleOccurrencesPage = typeof ScheduleOccurrencesPage.Type

export const ScheduleState = Schema.Struct({
  timezone: Schema.String,
  schedules: Schema.Array(ScheduleItem),
  checkin: Schema.NullOr(CheckinConfig),
  nextCheckin: Schema.NullOr(Schema.Finite),
  watches: Schema.Array(WatchItem),
})
export type ScheduleState = typeof ScheduleState.Type

export const McpServer = Schema.Struct({
  id: Schema.String,
  transport: Schema.Literals(['stdio', 'http']),
  command: Schema.optional(Schema.String),
  args: Schema.optional(Schema.Array(Schema.String)),
  url: Schema.optional(Schema.String),
  enabled: Schema.Boolean,
  auth: Schema.Literals(['none', 'headers', 'oauth']),
  status: Schema.Literals([
    'connected',
    'connecting',
    'idle',
    'disconnected',
    'needs-login',
    'error',
  ]),
  error: Schema.optional(Schema.String),
  toolCount: Schema.optional(Schema.Finite),
})
export type McpServer = typeof McpServer.Type

const StringMap = Schema.Record(Schema.String, Schema.String)

export const McpStdioPayload = Schema.Struct({
  id: Schema.String,
  transport: Schema.Literal('stdio'),
  command: Schema.String,
  args: Schema.optional(Schema.Array(Schema.String)),
  env: Schema.optional(StringMap),
})

export const McpHttpPayload = Schema.Struct({
  id: Schema.String,
  transport: Schema.Literal('http'),
  url: Schema.String,
  headers: Schema.optional(StringMap),
})

export const McpAddPayload = Schema.Union([McpStdioPayload, McpHttpPayload])

export const McpToolsPayload = Schema.Struct({
  id: Schema.String,
  tools: Schema.Array(Schema.Struct({ name: Schema.String, description: Schema.String })),
})
export type McpToolsPayload = typeof McpToolsPayload.Type

export const AgentMcpServer = Schema.Struct({
  id: Schema.String,
  enabledGlobal: Schema.Boolean,
  enabledForAgent: Schema.Boolean,
})
export type AgentMcpServer = typeof AgentMcpServer.Type

export const AgentMcpState = Schema.Struct({
  servers: Schema.Array(AgentMcpServer),
})
export type AgentMcpState = typeof AgentMcpState.Type

export const AgentSkillMode = Schema.Literals(['both', 'chat', 'task', 'off'])
export type AgentSkillMode = typeof AgentSkillMode.Type

export const AgentSkill = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  source: Schema.Literals(['managed', 'detected']),
  mode: AgentSkillMode,
})
export type AgentSkill = typeof AgentSkill.Type

export const AgentSkillDetail = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  source: Schema.Literals(['managed', 'detected']),
  content: Schema.String,
  files: Schema.Array(Schema.String),
})
export type AgentSkillDetail = typeof AgentSkillDetail.Type

export const AgentSkillsState = Schema.Struct({
  skills: Schema.Array(AgentSkill),
})
export type AgentSkillsState = typeof AgentSkillsState.Type

export const GithubSkillPreview = Schema.Struct({
  folder: Schema.String,
  name: Schema.String,
  description: Schema.String,
  files: Schema.Finite,
  bytes: Schema.Finite,
  conflict: Schema.NullOr(Schema.Literals(['managed', 'detected'])),
})
export type GithubSkillPreview = typeof GithubSkillPreview.Type

export const GithubSkillsPreview = Schema.Struct({
  repo: Schema.String,
  commit: Schema.String,
  path: Schema.String,
  skills: Schema.Array(GithubSkillPreview),
})
export type GithubSkillsPreview = typeof GithubSkillsPreview.Type

export const BackupConfig = Schema.Struct({
  enabled: Schema.Boolean,
  endpoint: Schema.String,
  region: Schema.String,
  bucket: Schema.String,
  prefix: Schema.String,
  accessKeyId: Schema.String,
  hasSecretKey: Schema.Boolean,
  pathStyle: Schema.Boolean,
  every: Schema.Finite,
  keep: Schema.Finite,
})
export type BackupConfig = typeof BackupConfig.Type

export const BackupEntry = Schema.Struct({
  key: Schema.String,
  size: Schema.Finite,
  lastModified: Schema.NullOr(Schema.String),
})
export type BackupEntry = typeof BackupEntry.Type

export const BackupState = Schema.Struct({
  config: Schema.NullOr(BackupConfig),
  lastBackupAt: Schema.NullOr(Schema.Finite),
  lastBackupKey: Schema.NullOr(Schema.String),
  lastBackupSize: Schema.NullOr(Schema.Finite),
  lastError: Schema.NullOr(Schema.String),
  nextBackupAt: Schema.NullOr(Schema.Finite),
  running: Schema.Boolean,
})
export type BackupState = typeof BackupState.Type

export const PluginVersion = Schema.Struct({
  version: Schema.Finite,
  createdAt: Schema.Finite,
})
export type PluginVersion = typeof PluginVersion.Type

export const PluginStatus = Schema.Literals(['running', 'starting', 'stopped', 'error'])
export type PluginStatus = typeof PluginStatus.Type

export const AgentPlugin = Schema.Struct({
  name: Schema.String,
  currentVersion: Schema.Finite,
  versions: Schema.Array(PluginVersion),
  enabled: Schema.Boolean,
  status: PluginStatus,
  error: Schema.NullOr(Schema.String),
  ui: Schema.NullOr(Schema.String),
})
export type AgentPlugin = typeof AgentPlugin.Type

export const ChatMessage = Schema.Struct({
  id: Schema.Finite,
  bot: Schema.Boolean,
  text: Schema.String,
  createdAt: Schema.Finite,
})
export type ChatMessage = typeof ChatMessage.Type

export const ChatPage = Schema.Struct({
  messages: Schema.Array(ChatMessage),
  hasMore: Schema.Boolean,
  working: Schema.Boolean,
  typingUntil: Schema.NullOr(Schema.Finite),
})
export type ChatPage = typeof ChatPage.Type

const AgentPayload = { agentId: Schema.String }

export const AgentsListRpc = Rpc.make('agents.list', {
  payload: EmptyPayload,
  success: Schema.Array(AgentSummary),
  error: Schema.String,
})

export const AgentsCreateRpc = Rpc.make('agents.create', {
  payload: { id: Schema.String, name: Schema.String },
  success: Schema.Array(AgentSummary),
  error: Schema.String,
})

export const AgentsRenameRpc = Rpc.make('agents.rename', {
  payload: { id: Schema.String, name: Schema.String },
  success: Schema.Array(AgentSummary),
  error: Schema.String,
})

export const AgentsUpdateRpc = Rpc.make('agents.update', {
  payload: {
    id: Schema.String,
    name: Schema.optional(Schema.NullOr(Schema.String)),
    enabled: Schema.optional(Schema.NullOr(Schema.Boolean)),
  },
  success: Schema.Array(AgentSummary),
  error: Schema.String,
})

export const AgentsRemoveRpc = Rpc.make('agents.remove', {
  payload: { id: Schema.String },
  success: Schema.Array(AgentSummary),
  error: Schema.String,
})

export const ProvidersListRpc = Rpc.make('providers.list', {
  payload: EmptyPayload,
  success: Schema.Array(Provider),
  error: Schema.String,
})

export const ProvidersAddRpc = Rpc.make('providers.add', {
  payload: {
    id: Schema.String,
    api: ProviderApi,
    baseUrl: Schema.String,
    apiKey: Schema.NullOr(Schema.String),
    models: Schema.optional(Schema.Array(Schema.String)),
  },
  success: Schema.Array(Provider),
  error: Schema.String,
})

export const ProvidersUpdateRpc = Rpc.make('providers.update', {
  payload: {
    id: Schema.String,
    baseUrl: Schema.optional(Schema.String),
    api: Schema.optional(ProviderApi),
  },
  success: Schema.Array(Provider),
  error: Schema.String,
})

export const ProvidersSetKeyRpc = Rpc.make('providers.setKey', {
  payload: { id: Schema.String, apiKey: Schema.NullOr(Schema.String) },
  success: Schema.Array(Provider),
  error: Schema.String,
})

export const ProvidersRemoveRpc = Rpc.make('providers.remove', {
  payload: { id: Schema.String },
  success: Schema.Array(Provider),
  error: Schema.String,
})

export const ProvidersRefreshRpc = Rpc.make('providers.refresh', {
  payload: { id: Schema.String },
  success: Schema.Array(Provider),
  error: Schema.String,
})

export const ModelsCatalogRpc = Rpc.make('models.catalog', {
  payload: EmptyPayload,
  success: ModelCatalog,
  error: Schema.String,
})

export const ModelsSetEnabledRpc = Rpc.make('models.setEnabled', {
  payload: {
    provider: Schema.String,
    model: Schema.String,
    enabled: Schema.Boolean,
  },
  success: ModelCatalog,
  error: Schema.String,
})

export const ModelsSetContextLimitRpc = Rpc.make('models.setContextLimit', {
  payload: {
    provider: Schema.String,
    model: Schema.String,
    limit: Schema.NullOr(Schema.Finite),
  },
  success: ModelCatalog,
  error: Schema.String,
})

export const ModelsSetImagesRpc = Rpc.make('models.setImages', {
  payload: {
    provider: Schema.String,
    model: Schema.String,
    images: Schema.Boolean,
  },
  success: ModelCatalog,
  error: Schema.String,
})

export const AgentsModelsGetRpc = Rpc.make('agents.models.get', {
  payload: AgentPayload,
  success: AgentModels,
  error: Schema.String,
})

export const AgentsModelsSetMainRpc = Rpc.make('agents.models.setMain', {
  payload: { agentId: Schema.String, slot: Schema.NullOr(Slot) },
  success: AgentModels,
  error: Schema.String,
})

export const AgentsModelsSetCompactionRpc = Rpc.make('agents.models.setCompaction', {
  payload: { agentId: Schema.String, slot: Schema.NullOr(Slot) },
  success: AgentModels,
  error: Schema.String,
})

export const AgentsModelsSetUtilityRpc = Rpc.make('agents.models.setUtility', {
  payload: { agentId: Schema.String, slot: Schema.NullOr(Slot) },
  success: AgentModels,
  error: Schema.String,
})

export const AgentsModelsSetDecisionRpc = Rpc.make('agents.models.setDecision', {
  payload: { agentId: Schema.String, slot: Schema.NullOr(DecisionSlot) },
  success: AgentModels,
  error: Schema.String,
})

export const GeneralGetRpc = Rpc.make('general.get', {
  payload: AgentPayload,
  success: GeneralSettings,
  error: Schema.String,
})

export const GeneralSetWebHomeRpc = Rpc.make('general.setWebHome', {
  payload: { agentId: Schema.String, enabled: Schema.Boolean },
  success: GeneralSettings,
  error: Schema.String,
})

export const InstructionsGetRpc = Rpc.make('instructions.get', {
  payload: AgentPayload,
  success: Instructions,
  error: Schema.String,
})

export const InstructionsSetRpc = Rpc.make('instructions.set', {
  payload: { agentId: Schema.String, text: Schema.String },
  success: Instructions,
  error: Schema.String,
})

export const InstructionsResetRpc = Rpc.make('instructions.reset', {
  payload: AgentPayload,
  success: Instructions,
  error: Schema.String,
})

export const UsageGetRpc = Rpc.make('usage.get', {
  payload: { agentId: Schema.String, days: Schema.Finite },
  success: UsageSummary,
  error: Schema.String,
})

export const ScheduleGetRpc = Rpc.make('schedule.get', {
  payload: AgentPayload,
  success: ScheduleState,
  error: Schema.String,
})

export const ScheduleOccurrencesRpc = Rpc.make('schedule.occurrences', {
  payload: {
    agentId: Schema.String,
    start: Schema.Finite,
    end: Schema.Finite,
    cursor: Schema.optional(Schema.NullOr(ScheduleOccurrenceCursor)),
  },
  success: ScheduleOccurrencesPage,
  error: Schema.String,
})

export const ScheduleSetTimezoneRpc = Rpc.make('schedule.setTimezone', {
  payload: { agentId: Schema.String, timezone: Schema.String },
  success: ScheduleState,
  error: Schema.String,
})

export const ScheduleAddRpc = Rpc.make('schedule.add', {
  payload: {
    agentId: Schema.String,
    text: Schema.String,
    kind: ScheduleKind,
    when: Schema.String,
    timezone: Schema.NullOr(Schema.String),
  },
  success: ScheduleState,
  error: Schema.String,
})

export const ScheduleRemoveRpc = Rpc.make('schedule.remove', {
  payload: { agentId: Schema.String, id: Schema.String },
  success: ScheduleState,
  error: Schema.String,
})

export const CheckinSetRpc = Rpc.make('checkin.set', {
  payload: {
    agentId: Schema.String,
    every: Schema.Finite,
    days: Schema.Array(Weekday),
    startHour: Schema.Finite,
    endHour: Schema.Finite,
    discordInbox: Schema.Boolean,
  },
  success: ScheduleState,
  error: Schema.String,
})

export const CheckinClearRpc = Rpc.make('checkin.clear', {
  payload: AgentPayload,
  success: ScheduleState,
  error: Schema.String,
})

export const WatchAddRpc = Rpc.make('watch.add', {
  payload: {
    agentId: Schema.String,
    text: Schema.String,
    until: Schema.NullOr(Schema.String),
  },
  success: ScheduleState,
  error: Schema.String,
})

export const WatchRemoveRpc = Rpc.make('watch.remove', {
  payload: { agentId: Schema.String, id: Schema.String },
  success: ScheduleState,
  error: Schema.String,
})

export const SecretsListRpc = Rpc.make('secrets.list', {
  payload: AgentPayload,
  success: SecretsPayload,
  error: Schema.String,
})

export const SecretsSetRpc = Rpc.make('secrets.set', {
  payload: { agentId: Schema.String, name: Schema.String, value: Schema.String },
  success: SecretsPayload,
  error: Schema.String,
})

export const SecretsRemoveRpc = Rpc.make('secrets.remove', {
  payload: { agentId: Schema.String, name: Schema.String },
  success: SecretsPayload,
  error: Schema.String,
})

export const SecretsImportFromAgentRpc = Rpc.make('secrets.importFromAgent', {
  payload: {
    agentId: Schema.String,
    fromAgentId: Schema.String,
    names: Schema.Array(Schema.String),
  },
  success: SecretsPayload,
  error: Schema.String,
})

export const SecretsRequestRpc = Rpc.make('secrets.request', {
  payload: {
    agentId: Schema.String,
    name: Schema.String,
    label: Schema.NullOr(Schema.String),
  },
  success: SecretRequestLink,
  error: Schema.String,
})

export const McpListRpc = Rpc.make('mcp.list', {
  payload: EmptyPayload,
  success: Schema.Array(McpServer),
  error: Schema.String,
})

export const McpAddRpc = Rpc.make('mcp.add', {
  payload: McpAddPayload,
  success: Schema.Array(McpServer),
  error: Schema.String,
})

export const McpUpdateRpc = Rpc.make('mcp.update', {
  payload: McpAddPayload,
  success: Schema.Array(McpServer),
  error: Schema.String,
})

export const McpRemoveRpc = Rpc.make('mcp.remove', {
  payload: { id: Schema.String },
  success: Schema.Array(McpServer),
  error: Schema.String,
})

export const McpSetEnabledRpc = Rpc.make('mcp.setEnabled', {
  payload: { id: Schema.String, enabled: Schema.Boolean },
  success: Schema.Array(McpServer),
  error: Schema.String,
})

export const McpLoginRpc = Rpc.make('mcp.login', {
  payload: { id: Schema.String },
  success: Schema.Struct({ url: Schema.String }),
  error: Schema.String,
})

export const McpToolsRpc = Rpc.make('mcp.tools', {
  payload: { id: Schema.String },
  success: McpToolsPayload,
  error: Schema.String,
})

export const AgentsMcpGetRpc = Rpc.make('agents.mcp.get', {
  payload: AgentPayload,
  success: AgentMcpState,
  error: Schema.String,
})

export const AgentsMcpSetEnabledRpc = Rpc.make('agents.mcp.setEnabled', {
  payload: { agentId: Schema.String, id: Schema.String, enabled: Schema.Boolean },
  success: AgentMcpState,
  error: Schema.String,
})

export const AgentsSkillsListRpc = Rpc.make('agents.skills.list', {
  payload: AgentPayload,
  success: AgentSkillsState,
  error: Schema.String,
})

export const AgentsSkillsSetModeRpc = Rpc.make('agents.skills.setMode', {
  payload: { agentId: Schema.String, name: Schema.String, mode: AgentSkillMode },
  success: AgentSkillsState,
  error: Schema.String,
})

export const AgentsSkillsRemoveRpc = Rpc.make('agents.skills.remove', {
  payload: { agentId: Schema.String, name: Schema.String },
  success: AgentSkillsState,
  error: Schema.String,
})

export const AgentsSkillsGithubPreviewRpc = Rpc.make('agents.skills.githubPreview', {
  payload: { agentId: Schema.String, url: Schema.String, path: Schema.String },
  success: GithubSkillsPreview,
  error: Schema.String,
})

export const AgentsSkillsGithubImportRpc = Rpc.make('agents.skills.githubImport', {
  payload: {
    agentId: Schema.String,
    repo: Schema.String,
    commit: Schema.String,
    folders: Schema.Array(Schema.String),
  },
  success: AgentSkillsState,
  error: Schema.String,
})

export const AgentsSkillsImportFromAgentRpc = Rpc.make('agents.skills.importFromAgent', {
  payload: {
    agentId: Schema.String,
    fromAgentId: Schema.String,
    names: Schema.Array(Schema.String),
  },
  success: AgentSkillsState,
  error: Schema.String,
})

export const AgentsSkillsReadRpc = Rpc.make('agents.skills.read', {
  payload: { agentId: Schema.String, name: Schema.String },
  success: AgentSkillDetail,
  error: Schema.String,
})

export const AgentsSkillsAdoptRpc = Rpc.make('agents.skills.adopt', {
  payload: { agentId: Schema.String, name: Schema.String },
  success: AgentSkillsState,
  error: Schema.String,
})

export const BackupGetRpc = Rpc.make('backup.get', {
  payload: EmptyPayload,
  success: BackupState,
  error: Schema.String,
})

export const BackupSaveRpc = Rpc.make('backup.save', {
  payload: {
    enabled: Schema.Boolean,
    endpoint: Schema.String,
    region: Schema.String,
    bucket: Schema.String,
    prefix: Schema.String,
    accessKeyId: Schema.String,
    secretAccessKey: Schema.optional(Schema.NullOr(Schema.String)),
    pathStyle: Schema.Boolean,
    every: Schema.Finite,
    keep: Schema.Finite,
  },
  success: BackupState,
  error: Schema.String,
})

export const BackupClearRpc = Rpc.make('backup.clear', {
  payload: EmptyPayload,
  success: BackupState,
  error: Schema.String,
})

export const BackupTestRpc = Rpc.make('backup.test', {
  payload: EmptyPayload,
  success: Schema.Struct({ ok: Schema.Literal(true) }),
  error: Schema.String,
})

export const BackupRunRpc = Rpc.make('backup.run', {
  payload: EmptyPayload,
  success: BackupState,
  error: Schema.String,
})

export const BackupListRpc = Rpc.make('backup.list', {
  payload: EmptyPayload,
  success: Schema.Struct({ backups: Schema.Array(BackupEntry) }),
  error: Schema.String,
})

export const PluginsListRpc = Rpc.make('plugins.list', {
  payload: AgentPayload,
  success: Schema.Array(AgentPlugin),
  error: Schema.String,
})

export const PluginsSetEnabledRpc = Rpc.make('plugins.setEnabled', {
  payload: {
    agentId: Schema.String,
    name: Schema.String,
    enabled: Schema.Boolean,
  },
  success: Schema.Array(AgentPlugin),
  error: Schema.String,
})

export const PluginsRollbackRpc = Rpc.make('plugins.rollback', {
  payload: { agentId: Schema.String, name: Schema.String, version: Schema.Finite },
  success: Schema.Array(AgentPlugin),
  error: Schema.String,
})

export const PluginsReloadRpc = Rpc.make('plugins.reload', {
  payload: { agentId: Schema.String, name: Schema.String },
  success: Schema.Array(AgentPlugin),
  error: Schema.String,
})

export const ChatHistoryRpc = Rpc.make('chat.history', {
  payload: { agentId: Schema.String, before: Schema.NullOr(Schema.Finite) },
  success: ChatPage,
  error: Schema.String,
})

export const ChatSendRpc = Rpc.make('chat.send', {
  payload: { agentId: Schema.String, text: Schema.String },
  success: ChatPage,
  error: Schema.String,
})

export const WebMessageFrame = Schema.Struct({
  type: Schema.Literal('webMessage'),
  agentId: Schema.String,
  message: ChatMessage,
})
export type WebMessageFrame = typeof WebMessageFrame.Type

export const TypingFrame = Schema.Struct({
  type: Schema.Literal('typing'),
  agentId: Schema.String,
  typingUntil: Schema.NullOr(Schema.Finite),
})
export type TypingFrame = typeof TypingFrame.Type

export const AgentActivityFrame = Schema.Struct({
  type: Schema.Literal('activity'),
  agentId: Schema.String,
  state: Schema.Literals(['busy', 'idle']),
})
export type AgentActivityFrame = typeof AgentActivityFrame.Type

export const ChangeTopic = Schema.Literals([
  'agents',
  'providers',
  'models',
  'plugins',
  'schedule',
  'usage',
  'secrets',
  'mcp',
  'skills',
  'backup',
])
export type ChangeTopic = typeof ChangeTopic.Type

export const ChangeFrame = Schema.Struct({
  type: Schema.Literal('changed'),
  topic: ChangeTopic,
  agentId: Schema.optional(Schema.String),
})
export type ChangeFrame = typeof ChangeFrame.Type

export const ServerPushFrame = Schema.Union([
  WebMessageFrame,
  TypingFrame,
  AgentActivityFrame,
  ChangeFrame,
])
export type ServerPushFrame = typeof ServerPushFrame.Type

export const EventsSubscribeRpc = Rpc.make('events.subscribe', {
  payload: EmptyPayload,
  success: ServerPushFrame,
  error: Schema.String,
  stream: true,
})

export const WebApiRpc = RpcGroup.make(
  AgentsListRpc,
  AgentsCreateRpc,
  AgentsRenameRpc,
  AgentsUpdateRpc,
  AgentsRemoveRpc,
  ProvidersListRpc,
  ProvidersAddRpc,
  ProvidersUpdateRpc,
  ProvidersSetKeyRpc,
  ProvidersRemoveRpc,
  ProvidersRefreshRpc,
  ModelsCatalogRpc,
  ModelsSetEnabledRpc,
  ModelsSetContextLimitRpc,
  ModelsSetImagesRpc,
  AgentsModelsGetRpc,
  AgentsModelsSetMainRpc,
  AgentsModelsSetCompactionRpc,
  AgentsModelsSetUtilityRpc,
  AgentsModelsSetDecisionRpc,
  GeneralGetRpc,
  GeneralSetWebHomeRpc,
  InstructionsGetRpc,
  InstructionsSetRpc,
  InstructionsResetRpc,
  UsageGetRpc,
  ScheduleGetRpc,
  ScheduleOccurrencesRpc,
  ScheduleSetTimezoneRpc,
  ScheduleAddRpc,
  ScheduleRemoveRpc,
  CheckinSetRpc,
  CheckinClearRpc,
  WatchAddRpc,
  WatchRemoveRpc,
  SecretsListRpc,
  SecretsSetRpc,
  SecretsRemoveRpc,
  SecretsImportFromAgentRpc,
  SecretsRequestRpc,
  McpListRpc,
  McpAddRpc,
  McpUpdateRpc,
  McpRemoveRpc,
  McpSetEnabledRpc,
  McpLoginRpc,
  McpToolsRpc,
  AgentsMcpGetRpc,
  AgentsMcpSetEnabledRpc,
  AgentsSkillsListRpc,
  AgentsSkillsSetModeRpc,
  AgentsSkillsRemoveRpc,
  AgentsSkillsGithubPreviewRpc,
  AgentsSkillsGithubImportRpc,
  AgentsSkillsImportFromAgentRpc,
  AgentsSkillsReadRpc,
  AgentsSkillsAdoptRpc,
  BackupGetRpc,
  BackupSaveRpc,
  BackupClearRpc,
  BackupTestRpc,
  BackupRunRpc,
  BackupListRpc,
  PluginsListRpc,
  PluginsSetEnabledRpc,
  PluginsRollbackRpc,
  PluginsReloadRpc,
  ChatHistoryRpc,
  ChatSendRpc,
  EventsSubscribeRpc,
)

export type WebApiRpcs = RpcGroup.Rpcs<typeof WebApiRpc>
export type RequestRpcs = Exclude<WebApiRpcs, { readonly _tag: 'events.subscribe' }>
export type RequestType = RequestRpcs['_tag']
export type RequestPayload<K extends RequestType> = Rpc.Payload<
  Extract<RequestRpcs, { readonly _tag: K }>
>
export type ReplyPayload<K extends RequestType> = Rpc.Success<
  Extract<RequestRpcs, { readonly _tag: K }>
>
