import { BunServices } from '@effect/platform-bun'
import { Context, Effect, Fiber, Layer, Path, PlatformError, Schema, Stream } from 'effect'
import { ChildProcess } from 'effect/process'

import { PluginSecrets } from '../secrets/PluginSecrets.ts'
import type { StoreError } from '../store/errors.ts'
import type { UnsealError } from '../store/crypto.ts'
import { ToolError, type Tool, type ToolContext } from '../toolkit/Tool.ts'
import { pluginError, PluginError } from './errors.ts'
import {
  copyTemplate,
  ensurePluginDataDir,
  readPluginLog,
  removePath,
  removePluginFiles,
  temporaryDirectory,
  writeBytes,
} from './files.ts'
import { installPlugin, type InstalledPlugin } from './Installer.ts'
import { PluginManifest, requiredSecretNames } from './manifest.ts'
import { pluginNameValid } from './paths.ts'
import { PluginStore, type PluginInfo } from './PluginStore.ts'
import {
  PluginRuntime,
  type PluginRuntimeStatus,
  type PluginSecretsRestartHook,
} from './Runtime.ts'

const stringifyJson = globalThis.JSON.stringify
const decodeManifest = Schema.decodeUnknownEffect(Schema.fromJsonString(PluginManifest))

interface PluginListEntry extends PluginInfo {
  readonly agents: ReadonlyArray<{
    readonly agentId: string
    readonly enabled: boolean
    readonly runtime: PluginRuntimeStatus | undefined
  }>
}

export interface PluginsService {
  readonly newPlugin: (
    workspace: string,
    name: string,
  ) => Effect.Effect<{ readonly path: string }, PluginError>
  readonly checkout: (
    name: string,
    workspace: string,
    version?: number,
  ) => Effect.Effect<{ readonly path: string }, PluginError | StoreError>
  readonly install: (
    folder: string,
    agentId: string,
    dataDir: string,
  ) => Effect.Effect<InstalledPlugin, PluginError | StoreError | UnsealError>
  readonly list: Effect.Effect<ReadonlyArray<PluginListEntry>, StoreError>
  readonly enable: (name: string, agentId: string) => Effect.Effect<void, PluginError | StoreError>
  readonly disable: (name: string, agentId: string) => Effect.Effect<void, PluginError | StoreError>
  readonly reload: (name: string, agentId: string) => Effect.Effect<void, PluginError>
  readonly logs: (
    name: string,
    agentId: string,
    lines?: number,
    since?: string,
  ) => Effect.Effect<string, PluginError>
  readonly rollback: (
    name: string,
    agentId: string,
    version?: number,
  ) => Effect.Effect<{ readonly version: number }, PluginError | StoreError>
  readonly remove: (name: string) => Effect.Effect<void, PluginError | StoreError>
}

export class Plugins extends Context.Service<Plugins, PluginsService>()(
  '@blob-1/core/plugins/Plugins',
) {}

interface CommandOutput {
  readonly code: number
  readonly stderr: string
}

const collectText = (stream: Stream.Stream<Uint8Array, PlatformError.PlatformError>) =>
  stream.pipe(Stream.decodeText(), Stream.mkString, Effect.orDie, Effect.forkChild)

const command = Effect.fn('Plugins.command')(
  function* (args: ReadonlyArray<string>, cwd: string) {
    const executable = args[0]
    if (executable === undefined) {
      return yield* new PluginError({ operation: 'Plugins.command', message: 'empty command' })
    }
    const handle = yield* ChildProcess.make(executable, args.slice(1), {
      cwd,
      stdin: 'ignore',
      stdout: 'ignore',
      stderr: 'pipe',
    })
    const stderrFiber = yield* collectText(handle.stderr)
    const status = yield* handle.exitStatus
    const stderr = yield* Fiber.join(stderrFiber)
    return { code: status._tag === 'Exited' ? status.code : 1, stderr } satisfies CommandOutput
  },
  Effect.scoped,
  Effect.provide(BunServices.layer),
  Effect.mapError(pluginError('Plugins.command')),
)

const checkedCommand = Effect.fn('Plugins.checkedCommand')(function* (
  args: ReadonlyArray<string>,
  cwd: string,
) {
  const output = yield* command(args, cwd)
  if (output.code !== 0) {
    return yield* new PluginError({
      operation: 'Plugins.command',
      message: `\`${args.join(' ')}\` exited with ${output.code}\n${output.stderr.trim()}`,
    })
  }
})

const withRuntimeAgents = (info: PluginInfo, statuses: ReadonlyArray<PluginRuntimeStatus>) => ({
  ...info,
  agents: info.agents.map(agent => ({
    ...agent,
    runtime: statuses.find(
      status => status.plugin === info.name && status.agentId === agent.agentId,
    ),
  })),
})

const makePlugins = Effect.fn('Plugins.make')(function* (
  dataDir: string,
  restartHook?: PluginSecretsRestartHook,
) {
  const store = yield* PluginStore
  const runtime = yield* PluginRuntime
  const pluginSecrets = yield* PluginSecrets
  const path = yield* Path.Path
  restartHook?.connect(runtime)

  const newPlugin = Effect.fn('Plugins.newPlugin')(function* (workspace: string, name: string) {
    if (!pluginNameValid(name)) {
      return yield* new PluginError({
        operation: 'Plugins.new',
        message: `invalid plugin name '${name}'`,
      })
    }
    const created = yield* copyTemplate(workspace, name)
    return { path: created }
  })

  const checkout = Effect.fn('Plugins.checkout')(function* (
    name: string,
    workspace: string,
    version?: number,
  ) {
    const stored = yield* store.version(name, version)
    if (stored === undefined) {
      return yield* new PluginError({
        operation: 'Plugins.checkout',
        message:
          version === undefined
            ? `unknown plugin ${name}`
            : `unknown version ${version} of ${name}`,
      })
    }
    const target = path.join(workspace, 'plugins', name)
    const temporary = yield* temporaryDirectory('blob-plugin-checkout-')
    const work = Effect.gen(function* () {
      const archive = path.join(temporary, 'source.tar.gz')
      yield* writeBytes(archive, stored.source)
      yield* removePath(target)
      yield* ensurePluginDataDir(target)
      yield* checkedCommand(['tar', '-xzf', archive, '-C', target], temporary)
      return { path: target }
    })
    return yield* work.pipe(Effect.ensuring(removePath(temporary).pipe(Effect.ignore)))
  })

  const install = Effect.fn('Plugins.install')(function* (
    folder: string,
    agentId: string,
    installDataDir: string,
  ) {
    const installed = yield* installPlugin({
      folder,
      enableFor: agentId,
      dataDir: installDataDir,
    }).pipe(
      Effect.provideService(PluginStore, store),
      Effect.provideService(PluginSecrets, pluginSecrets),
    )
    const agents = yield* store.enabledAgents(installed.name)
    yield* Effect.forEach(
      agents,
      row => runtime.reload(installed.name, row.agentId).pipe(Effect.ignore),
      { discard: true },
    )
    return installed
  })

  const list = Effect.gen(function* () {
    const plugins = yield* store.list
    const statuses = yield* runtime.statuses()
    return plugins.map(info => withRuntimeAgents(info, statuses))
  })

  const enable = Effect.fn('Plugins.enable')(function* (name: string, agentId: string) {
    const info = yield* store.plugin(name)
    if (info === undefined) {
      return yield* new PluginError({
        operation: 'Plugins.enable',
        message: `unknown plugin ${name}`,
      })
    }
    const stored = yield* store.version(name)
    if (stored === undefined) {
      return yield* new PluginError({
        operation: 'Plugins.enable',
        message: `plugin ${name} has no installed version`,
      })
    }
    const manifest = yield* decodeManifest(stored.manifest).pipe(
      Effect.mapError(
        error => new PluginError({ operation: 'Plugins.enable.manifest', message: error.message }),
      ),
    )
    yield* store.ensureAgent(name, agentId)
    const present = yield* pluginSecrets.listNames(name, agentId)
    const missing = requiredSecretNames(manifest).filter(secret => !present.includes(secret))
    if (missing.length > 0) {
      return yield* new PluginError({
        operation: 'Plugins.enable.secrets',
        message: `missing required plugin secrets for agent '${agentId}': ${missing.join(', ')}`,
      })
    }
    yield* store.setEnabled(name, agentId, true)
    yield* runtime.start(name, agentId)
  })

  const disable = Effect.fn('Plugins.disable')(function* (name: string, agentId: string) {
    yield* store.setEnabled(name, agentId, false)
    yield* runtime.stop(name, agentId)
  })

  const reload = Effect.fn('Plugins.reload')(function* (name: string, agentId: string) {
    yield* runtime.reload(name, agentId)
  })

  const logs = Effect.fn('Plugins.logs')(function* (
    name: string,
    agentId: string,
    lines?: number,
    since?: string,
  ) {
    return yield* readPluginLog(dataDir, name, agentId, lines, since)
  })

  const rollback = Effect.fn('Plugins.rollback')(function* (
    name: string,
    _agentId: string,
    version?: number,
  ) {
    const info = yield* store.plugin(name)
    if (info === undefined) {
      return yield* new PluginError({
        operation: 'Plugins.rollback',
        message: `unknown plugin ${name}`,
      })
    }
    const target =
      version ?? info.versions.findLast(row => row.version < info.currentVersion)?.version
    if (target === undefined) {
      return yield* new PluginError({
        operation: 'Plugins.rollback',
        message: `${name} has no earlier version`,
      })
    }
    const stored = yield* store.version(name, target)
    if (stored === undefined) {
      return yield* new PluginError({
        operation: 'Plugins.rollback',
        message: `unknown version ${target} of ${name}`,
      })
    }
    yield* store.setCurrentVersion(name, target)
    const agents = yield* store.enabledAgents(name)
    yield* Effect.forEach(agents, row => runtime.reload(name, row.agentId).pipe(Effect.ignore), {
      discard: true,
    })
    return { version: target }
  })

  const remove = Effect.fn('Plugins.remove')(function* (name: string) {
    const info = yield* store.plugin(name)
    if (info === undefined) {
      return yield* new PluginError({
        operation: 'Plugins.remove',
        message: `unknown plugin ${name}`,
      })
    }
    for (const agent of info.agents) yield* runtime.stop(name, agent.agentId).pipe(Effect.ignore)
    yield* store.remove(name)
    yield* removePluginFiles(dataDir, name)
  })

  return Plugins.of({
    newPlugin,
    checkout,
    install,
    list,
    enable,
    disable,
    reload,
    logs,
    rollback,
    remove,
  })
})

export const pluginsLayer = (dataDir: string, restartHook?: PluginSecretsRestartHook) =>
  Layer.effect(Plugins, makePlugins(dataDir, restartHook)).pipe(Layer.provide(BunServices.layer))

const PluginToolArgs = Schema.Struct({
  action: Schema.Literals([
    'new',
    'checkout',
    'install',
    'list',
    'enable',
    'disable',
    'logs',
    'rollback',
    'remove',
  ]),
  name: Schema.optionalKey(Schema.String),
  path: Schema.optionalKey(Schema.String),
  version: Schema.optionalKey(Schema.Int),
  lines: Schema.optionalKey(Schema.Int),
  since: Schema.optionalKey(Schema.String),
})
const decodePluginToolArgs = Schema.decodeUnknownEffect(Schema.fromJsonString(PluginToolArgs))

const toolText = (text: string) => ({ content: text })
const asToolError = (error: { readonly message: string }) =>
  new ToolError({ message: error.message })

const needName = (args: Schema.Schema.Type<typeof PluginToolArgs>) =>
  args.name === undefined
    ? Effect.fail(new ToolError({ message: 'name is required for this action' }))
    : Effect.succeed(args.name)

export const pluginTool = (plugins: PluginsService, dataDir: string) =>
  ({
    spec: {
      name: 'plugin',
      description:
        'Manage workspace plugins for this agent: new, checkout, install, list, enable, disable, logs, rollback, remove.',
      inputSchema: stringifyJson({
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: [
              'new',
              'checkout',
              'install',
              'list',
              'enable',
              'disable',
              'logs',
              'rollback',
              'remove',
            ],
          },
          name: { type: 'string' },
          path: { type: 'string', description: 'plugin folder for install' },
          version: { type: 'integer' },
          lines: { type: 'integer' },
          since: { type: 'string', description: 'unix seconds or ISO time' },
        },
        required: ['action'],
      }),
    },
    scopes: ['task'],
    available: (context: ToolContext) => context.origin === 'web',
    run: Effect.fn('PluginTool.run')(function* (raw: string, context: ToolContext) {
      const path = yield* Path.Path
      const args = yield* decodePluginToolArgs(raw).pipe(
        Effect.mapError(
          error => new ToolError({ message: `invalid plugin arguments: ${error.message}` }),
        ),
      )
      if (args.action === 'list') {
        const entries = yield* plugins.list.pipe(Effect.mapError(asToolError))
        if (entries.length === 0) return toolText('no plugins installed')
        return toolText(
          entries
            .map(entry => {
              const agent = entry.agents.find(row => row.agentId === context.agentId)
              const state =
                agent?.enabled === true ? (agent.runtime?.status ?? 'starting') : 'disabled'
              return `${entry.name} v${entry.currentVersion} ${state}`
            })
            .join('\n'),
        )
      }
      if (args.action === 'new') {
        const name = yield* needName(args)
        const created = yield* plugins
          .newPlugin(context.workspace, name)
          .pipe(Effect.mapError(asToolError))
        return toolText(`created ${created.path}`)
      }
      if (args.action === 'install') {
        if (args.path === undefined)
          return yield* new ToolError({ message: 'path is required for install' })
        const installed = yield* plugins
          .install(path.resolve(context.workspace, args.path), context.agentId, dataDir)
          .pipe(Effect.mapError(asToolError))
        return toolText(
          `installed ${installed.name} v${installed.version} (${installed.hash.slice(0, 12)})`,
        )
      }
      const name = yield* needName(args)
      if (args.action === 'checkout') {
        const checked = yield* plugins
          .checkout(name, context.workspace, args.version)
          .pipe(Effect.mapError(asToolError))
        return toolText(`checked out ${name} to ${checked.path}`)
      }
      if (args.action === 'enable') {
        yield* plugins.enable(name, context.agentId).pipe(Effect.mapError(asToolError))
        return toolText(`enabled ${name}`)
      }
      if (args.action === 'disable') {
        yield* plugins.disable(name, context.agentId).pipe(Effect.mapError(asToolError))
        return toolText(`disabled ${name}`)
      }
      if (args.action === 'logs') {
        const logs = yield* plugins
          .logs(name, context.agentId, args.lines, args.since)
          .pipe(Effect.mapError(asToolError))
        return toolText(logs === '' ? 'no log lines' : logs)
      }
      if (args.action === 'rollback') {
        const rolled = yield* plugins
          .rollback(name, context.agentId, args.version)
          .pipe(Effect.mapError(asToolError))
        return toolText(`rolled back ${name} to v${rolled.version}`)
      }
      yield* plugins.remove(name).pipe(Effect.mapError(asToolError))
      return toolText(`removed ${name}`)
    }, Effect.provide(BunServices.layer)),
  }) satisfies Tool
