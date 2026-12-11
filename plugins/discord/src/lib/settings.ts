import { Effect, Schema } from 'effect'

import { ToolContext } from '../agent/services/tools.ts'

export const AccessEffect = Schema.Literals(['allow', 'block'])
export type AccessEffect = typeof AccessEffect.Type

const AccessScope = Schema.Literals(['global', 'server', 'channel'])
type AccessScope = typeof AccessScope.Type

export const InteractionMode = Schema.Literals(['mention-only', 'always', 'auto'])
export type InteractionMode = typeof InteractionMode.Type

const InteractionScope = Schema.Literals(['server', 'channel', 'user'])
type InteractionScope = typeof InteractionScope.Type

const ReplyMode = Schema.Literals(['auto', 'thread', 'direct'])
type ReplyMode = typeof ReplyMode.Type

const ReplyScope = Schema.Literals(['server', 'channel'])
type ReplyScope = typeof ReplyScope.Type

export const AccessRule = Schema.Struct({
  userId: Schema.NullOr(Schema.String),
  scope: AccessScope,
  scopeId: Schema.NullOr(Schema.String),
  effect: AccessEffect,
})
export type AccessRule = typeof AccessRule.Type

const InteractionOverride = Schema.Struct({
  scope: InteractionScope,
  guildId: Schema.NullOr(Schema.String),
  targetId: Schema.String,
  mode: InteractionMode,
})
type InteractionOverride = typeof InteractionOverride.Type

const ReplyOverride = Schema.Struct({
  scope: ReplyScope,
  targetId: Schema.String,
  mode: ReplyMode,
})
type ReplyOverride = typeof ReplyOverride.Type

export interface DiscordSettings {
  readonly autoRespond: boolean
  readonly defaultAccess: AccessEffect
  readonly defaultInteractionMode: InteractionMode
  readonly defaultReplyMode: ReplyMode
  readonly accessRules: ReadonlyArray<AccessRule>
  readonly interactionModes: ReadonlyArray<InteractionOverride>
  readonly replyModes: ReadonlyArray<ReplyOverride>
}

class SettingsError extends Schema.TaggedError<SettingsError, { readonly brand: unique symbol }>()(
  'SettingsError',
  { message: Schema.String },
) {}

const settingsError = (message: string) => new SettingsError({ message })

const decodeJson = <A>(schema: Schema.Decoder<A>) => Schema.decodeUnknownEffect(schema)
const decodeAccessRule = decodeJson(AccessRule)
const decodeInteractionOverride = decodeJson(InteractionOverride)
const decodeReplyOverride = decodeJson(ReplyOverride)
const decodeAccessEffect = decodeJson(AccessEffect)
const decodeInteractionMode = decodeJson(InteractionMode)
const decodeReplyMode = decodeJson(ReplyMode)
const decodeBoolean = decodeJson(Schema.Boolean)

const keyPart = (value: string | null) => value ?? '-'
const accessKey = (rule: AccessRule) =>
  `access/${keyPart(rule.userId)}/${rule.scope}/${keyPart(rule.scopeId)}`
const interactionKey = (override: InteractionOverride) =>
  `interaction/${override.scope}/${keyPart(override.guildId)}/${override.targetId}`
const replyKey = (override: ReplyOverride) => `reply/${override.scope}/${override.targetId}`

const readValue = Effect.fn('DiscordSettings.readValue')(function* <A>(
  key: string,
  decode: (value: Schema.Json) => Effect.Effect<A, Schema.SchemaError>,
  fallback: A,
) {
  const entry = yield* Agent.Kv.get(key)
  if (entry === null) return fallback
  return yield* decode(entry.value)
})

const readRules = Effect.gen(function* () {
  const entries = yield* Agent.Kv.list('access/')
  const rules: Array<AccessRule> = []
  for (const entry of entries) rules.push(yield* decodeAccessRule(entry.value))
  return rules
})

const readInteractionModes = Effect.gen(function* () {
  const entries = yield* Agent.Kv.list('interaction/')
  const rules: Array<InteractionOverride> = []
  for (const entry of entries) rules.push(yield* decodeInteractionOverride(entry.value))
  return rules
})

const readReplyModes = Effect.gen(function* () {
  const entries = yield* Agent.Kv.list('reply/')
  const rules: Array<ReplyOverride> = []
  for (const entry of entries) rules.push(yield* decodeReplyOverride(entry.value))
  return rules
})

export const loadSettings = Effect.gen(function* () {
  return {
    autoRespond: yield* readValue('config/auto-respond', decodeBoolean, true),
    defaultAccess: yield* readValue('config/default-access', decodeAccessEffect, 'block'),
    defaultInteractionMode: yield* readValue(
      'config/default-interaction-mode',
      decodeInteractionMode,
      'auto',
    ),
    defaultReplyMode: yield* readValue('config/default-reply-mode', decodeReplyMode, 'auto'),
    accessRules: yield* readRules,
    interactionModes: yield* readInteractionModes,
    replyModes: yield* readReplyModes,
  }
})

const optionalString = Schema.optionalKey(Schema.String)

export const DiscordToolInput = Schema.Struct({
  action: Schema.Literals([
    'show',
    'set_auto_respond',
    'set_interaction_mode',
    'clear_interaction_mode',
    'set_reply_mode',
    'clear_reply_mode',
    'set_default_access',
    'set_access_rule',
    'clear_access_rule',
  ]).annotate({ description: 'What to do' }),
  target: optionalString.annotate({
    description: 'Channel, server, or user id for the scope being changed',
  }),
  to: optionalString.annotate({
    description:
      'Destination token like d12 from a <message>; resolves to a thread/channel for interaction mode or a channel for reply mode',
  }),
  scope: Schema.optionalKey(Schema.Literals(['default', 'server', 'channel', 'user'])).annotate({
    description:
      'Scope for access, interaction or reply mode; default sets the messenger-wide default, user is interaction-mode only and requires guild_id',
  }),
  guild_id: optionalString.annotate({
    description: 'Discord server id (required for scope user interaction mode)',
  }),
  mode: optionalString.annotate({
    description:
      'mention-only, always or auto for interaction mode; auto, thread or direct for reply mode',
  }),
  enabled: Schema.optionalKey(Schema.Boolean).annotate({
    description: 'Whether Auto-respond is enabled (for set_auto_respond)',
  }),
  effect: Schema.optionalKey(AccessEffect).annotate({
    description: 'allow or block for access rules',
  }),
  user_id: optionalString.annotate({
    description: 'Person id for an access rule; omit for everyone',
  }),
})
export type DiscordToolInput = typeof DiscordToolInput.Type

export const DISCORD_TOOL_DESCRIPTION =
  'Show or change Discord settings: access rules, Auto-respond, interaction modes, and reply modes. Interaction scope default sets the messenger-wide default; user scope requires guild_id. Reply scope user is invalid. Access rules are checked person first, then everyone, narrower place before broader. Only run mutation actions (set_* or clear_*) when asked from web chat.'

const clean = (value: string | undefined) => {
  const trimmed = value?.trim()
  return trimmed === '' ? undefined : trimmed
}

const required = (value: string | undefined, field: string) => {
  const found = clean(value)
  if (found === undefined) throw settingsError(`${field} is required`)
  return found
}

const parseInteractionMode = (value: string) => {
  if (value === 'mention-only') return 'mention-only'
  if (value === 'always') return 'always'
  if (value === 'auto') return 'auto'
  throw settingsError('mode must be mention-only, always or auto')
}

const parseReplyMode = (value: string) => {
  if (value === 'auto') return 'auto'
  if (value === 'thread') return 'thread'
  if (value === 'direct') return 'direct'
  throw settingsError('mode must be auto, thread or direct')
}

const parseScope = (value: string | undefined) => {
  if (value === undefined || value === 'channel') return 'channel'
  if (value === 'default') return 'default'
  if (value === 'server') return 'server'
  if (value === 'user') return 'user'
  throw settingsError('scope must be default, server, channel or user')
}

const numericTarget = (value: string, field = 'target') => {
  if (!/^\d+$/u.test(value) || Number(value) === 0) {
    throw settingsError(`${field} must be a numeric Discord id`)
  }
  return value
}

interface ScopedTarget {
  readonly scope: 'server' | 'channel' | 'user'
  readonly guildId: string | null
  readonly targetId: string
}

const scopedTarget = (input: DiscordToolInput, reply: boolean) => {
  if (clean(input.to) !== undefined) {
    throw settingsError('destination tokens are not available to plugin settings yet; use target')
  }
  const scope = parseScope(clean(input.scope))
  if (reply && scope === 'user') throw settingsError('scope user is interaction-mode only')
  if (scope === 'default') return 'default'
  const targetId = numericTarget(required(input.target, 'target'))
  const guildId = clean(input.guild_id)
  if (scope === 'user') {
    if (guildId === undefined) throw settingsError('guild_id is required for user scope')
    return { scope, guildId: numericTarget(guildId, 'guild_id'), targetId } as const
  }
  if (guildId !== undefined) throw settingsError('guild_id applies only to user scope')
  return { scope, guildId: null, targetId } as const
}

const formatShow = (settings: DiscordSettings) => {
  const lines = [
    `auto_respond: ${settings.autoRespond}`,
    `access default: ${settings.defaultAccess}`,
  ]
  if (settings.accessRules.length === 0) lines.push('access rules: none')
  else {
    lines.push('access rules:')
    for (const rule of settings.accessRules) {
      lines.push(
        `  ${rule.userId ?? 'everyone'} ${rule.scope} ${rule.scopeId ?? 'global'} ${rule.effect}`,
      )
    }
  }
  lines.push(`interaction_mode default: ${settings.defaultInteractionMode}`)
  if (settings.interactionModes.length === 0) lines.push('interaction overrides: none')
  else {
    lines.push('interaction overrides:')
    for (const item of settings.interactionModes) {
      const guild = item.guildId === null ? '' : ` guild=${item.guildId}`
      lines.push(`  ${item.scope} ${item.targetId}${guild} ${item.mode}`)
    }
  }
  lines.push(`reply_mode default: ${settings.defaultReplyMode}`)
  if (settings.replyModes.length === 0) lines.push('reply overrides: none')
  else {
    lines.push('reply overrides:')
    for (const item of settings.replyModes) {
      lines.push(`  ${item.scope} ${item.targetId} ${item.mode}`)
    }
  }
  return lines.join('\n')
}

const interactionOverrideFrom = (
  target: Exclude<ScopedTarget, 'default'>,
  mode: InteractionMode,
) => ({
  scope: target.scope,
  guildId: target.guildId,
  targetId: target.targetId,
  mode,
})

const runSetInteraction = Effect.fn('DiscordSettings.runSetInteraction')(function* (
  input: DiscordToolInput,
) {
  const mode = parseInteractionMode(required(input.mode, 'mode'))
  const target = scopedTarget(input, false)
  if (target === 'default') {
    yield* Agent.Kv.set('config/default-interaction-mode', mode)
    return `interaction_mode: default ${mode}`
  }
  const override = interactionOverrideFrom(target, mode)
  yield* Agent.Kv.set(interactionKey(override), override)
  return `interaction_mode: ${override.scope} ${override.targetId} ${override.mode}`
})

const runClearInteraction = Effect.fn('DiscordSettings.runClearInteraction')(function* (
  input: DiscordToolInput,
) {
  const target = scopedTarget(input, false)
  if (target === 'default') {
    yield* Agent.Kv.set('config/default-interaction-mode', 'auto')
    return 'interaction_mode: default auto'
  }
  const override = interactionOverrideFrom(target, 'auto')
  const key = interactionKey(override)
  const existing = yield* Agent.Kv.get(key)
  if (existing === null) return yield* settingsError('interaction mode not found')
  yield* Agent.Kv.delete(key)
  return `interaction_mode cleared: ${target.scope} ${target.targetId}`
})

const runSetReply = Effect.fn('DiscordSettings.runSetReply')(function* (input: DiscordToolInput) {
  const mode = parseReplyMode(required(input.mode, 'mode'))
  const target = scopedTarget(input, true)
  if (target === 'default') {
    yield* Agent.Kv.set('config/default-reply-mode', mode)
    return `reply_mode: default ${mode}`
  }
  if (target.scope === 'user') return yield* settingsError('scope user is interaction-mode only')
  const override: ReplyOverride = { scope: target.scope, targetId: target.targetId, mode }
  yield* Agent.Kv.set(replyKey(override), override)
  return `reply_mode: ${override.scope} ${override.targetId} ${override.mode}`
})

const runClearReply = Effect.fn('DiscordSettings.runClearReply')(function* (
  input: DiscordToolInput,
) {
  const target = scopedTarget(input, true)
  if (target === 'default') {
    yield* Agent.Kv.set('config/default-reply-mode', 'auto')
    return 'reply_mode: default auto'
  }
  if (target.scope === 'user') return yield* settingsError('scope user is interaction-mode only')
  const key = replyKey({ scope: target.scope, targetId: target.targetId, mode: 'auto' })
  const existing = yield* Agent.Kv.get(key)
  if (existing === null) return yield* settingsError('reply mode not found')
  yield* Agent.Kv.delete(key)
  return `reply_mode cleared: ${target.scope} ${target.targetId}`
})

const accessRuleFromInput = (input: DiscordToolInput, effect: AccessEffect) => {
  if (clean(input.to) !== undefined) {
    throw settingsError('destination tokens are not available to plugin settings yet; use target')
  }
  const user = clean(input.user_id)
  const userId = user === undefined ? null : numericTarget(user, 'user_id')
  const scopeInput = clean(input.scope)
  if (scopeInput === undefined || scopeInput === 'default') {
    if (clean(input.target) !== undefined)
      throw settingsError('target is not used for global access rules')
    return { userId, scope: 'global', scopeId: null, effect } as const
  }
  if (scopeInput !== 'server' && scopeInput !== 'channel') {
    throw settingsError('access scope must be global, server or channel')
  }
  const target = numericTarget(required(input.target, 'target'))
  return { userId, scope: scopeInput, scopeId: target, effect } as const
}

export const runDiscordTool = Effect.fn('DiscordSettings.runDiscordTool')(
  // oxlint-disable-next-line eslint/complexity -- the settings action dispatcher mirrors the Rust tool action surface.
  function* (input: DiscordToolInput) {
    if (input.action === 'show') return formatShow(yield* loadSettings)
    const context = yield* ToolContext
    if (context.origin !== 'web') {
      return yield* settingsError('Discord settings mutations can only be invoked from web chat')
    }
    if (input.action === 'set_auto_respond') {
      if (input.enabled === undefined) {
        return yield* settingsError('enabled is required for set_auto_respond')
      }
      yield* Agent.Kv.set('config/auto-respond', input.enabled)
      return `auto_respond: ${input.enabled}`
    }
    if (input.action === 'set_interaction_mode') return yield* runSetInteraction(input)
    if (input.action === 'clear_interaction_mode') return yield* runClearInteraction(input)
    if (input.action === 'set_reply_mode') return yield* runSetReply(input)
    if (input.action === 'clear_reply_mode') return yield* runClearReply(input)
    if (input.action === 'set_default_access') {
      const effect = input.effect
      if (effect === undefined)
        return yield* settingsError('effect is required for set_default_access')
      yield* Agent.Kv.set('config/default-access', effect)
      return `access default: ${effect}`
    }
    const effect = input.effect ?? (input.action === 'set_access_rule' ? undefined : 'block')
    if (input.action === 'set_access_rule') {
      if (effect === undefined)
        return yield* settingsError('effect is required for set_access_rule')
      const rule = accessRuleFromInput(input, effect)
      yield* Agent.Kv.set(accessKey(rule), rule)
      return `access rule: ${rule.userId ?? 'everyone'} ${rule.scope} ${rule.scopeId ?? 'global'} ${rule.effect}`
    }
    const rule = accessRuleFromInput(input, 'block')
    const key = accessKey(rule)
    const existing = yield* Agent.Kv.get(key)
    if (existing === null) return yield* settingsError('access rule not found')
    yield* Agent.Kv.delete(key)
    return `access rule cleared: ${rule.userId ?? 'everyone'} ${rule.scope} ${rule.scopeId ?? 'global'}`
  },
)
