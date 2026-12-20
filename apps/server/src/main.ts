import { LocalEnvironmentLive } from '@blob-1/environment/local'
import { LanguageLive } from '@blob-1/llm/live'
import { version } from '@blob-1/shared/version'
import {
  BunCrypto,
  BunHttpClient,
  BunHttpServer,
  BunRuntime,
  BunServices,
} from '@effect/platform-bun'
import { HttpServer } from 'effect/http'
import { Argument, Command, Flag, Prompt } from 'effect/cli'
import {
  Config,
  Console,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  PubSub,
  Redacted,
  Stdio,
  Stream,
} from 'effect'
import { sqliteLayer } from '@blob-1/storage/sqlite'
import { PresenceLive } from '@blob-1/messenger/presence'
import { Changes, Settings, problem } from '@blob-1/shared'
import { Vault } from '@blob-1/secrets/vault'
import { serve } from './http/server.ts'
import { upload } from '@blob-1/backup'
import { restore } from '@blob-1/backup/restore'
import { saveSnapshot } from '@blob-1/backup/snapshot'
import { launcher } from './runtime/launcher.ts'
import { update } from './runtime/update.ts'
import { manageService, lock } from './service.ts'
import { loggingLayer } from './logging.ts'

const directoryOptions = {
  dataDir: Flag.String('data-dir').pipe(Flag.withDefault('')),
  workspace: Flag.String('workspace').pipe(Flag.withDefault('')),
  skillsDir: Flag.String('skills-dir').pipe(Flag.withDefault('')),
}
const root = Command.make('blob-1').pipe(Command.withSharedFlags(directoryOptions))
const serverOptions = {
  web: Flag.String('web').pipe(Flag.withDefault('127.0.0.1:7878')),
  publicUrl: Flag.String('public-url').pipe(Flag.withDefault('')),
}
const directories = Effect.gen(function* () {
  const paths = yield* root
  const path = yield* Path.Path
  const fs = yield* FileSystem.FileSystem
  const home = yield* Config.String('HOME')
  const xdg = yield* Config.String('XDG_DATA_HOME').pipe(
    Config.withDefault(path.join(home, '.local/share')),
  )
  const dataDir = path.resolve(paths.dataDir || path.join(xdg, 'blob-1'))
  const workspace = path.resolve(paths.workspace || path.join(dataDir, 'workspace'))
  const skillsDir = path.resolve(paths.skillsDir || path.join(home, '.agents/skills'))
  yield* fs.makeDirectory(dataDir, { recursive: true, mode: 0o700 })
  return { dataDir, workspace, skillsDir }
})
const database = (dir: string) => Vault.layer.pipe(Layer.provideMerge(sqliteLayer(dir)))
const server = Command.make(
  'serve',
  serverOptions,
  Effect.fn('server')(function* ({ web, publicUrl }) {
    const dirs = yield* directories
    const fs = yield* FileSystem.FileSystem
    const endpoint = yield* Effect.try({
      try: () => new URL('http://' + web),
      catch: () => problem('Invalid web address'),
    })
    if (publicUrl && (!URL.canParse(publicUrl) || !/^https?:\/\//.test(publicUrl)))
      return yield* problem('Invalid public URL')
    yield* fs.makeDirectory(dirs.workspace, { recursive: true })
    const host = endpoint.hostname.replace(/^\[|\]$/g, '')
    const port = Number(endpoint.port || 80)
    yield* lock(dirs.dataDir)
    const http = BunHttpServer.layer({ hostname: host, port })
    const config = Layer.effect(
      Settings,
      Effect.gen(function* () {
        const serverAddress = (yield* HttpServer.HttpServer).address
        const bound = 'port' in serverAddress ? serverAddress.port : port
        const extensionUrl = `ws://${host === '0.0.0.0' ? '127.0.0.1' : endpoint.hostname}:${bound}/ws/extension`
        return { ...dirs, extensionUrl, publicUrl: publicUrl.replace(/\/+$/, '') || null }
      }),
    ).pipe(Layer.provideMerge(http))
    const live = Layer.mergeAll(
      LocalEnvironmentLive,
      database(dirs.dataDir),
      Layer.effect(Changes, PubSub.sliding<string>(256)),
      PresenceLive,
    ).pipe(Layer.provideMerge(config))
    return yield* serve.pipe(
      Effect.scoped,
      Effect.provide(
        LanguageLive.pipe(Layer.provideMerge(live), Layer.provideMerge(loggingLayer(dirs.dataDir))),
      ),
    )
  }, Effect.scoped),
)
const promptKey = (message: string) =>
  Prompt.run(Prompt.Hidden({ message })).pipe(Effect.map(Redacted.value))
const appKey = Effect.gen(function* () {
  const env = yield* Config.Redacted('BLOB_1_APP_KEY').pipe(Config.withDefault(Redacted.make('')))
  if (Redacted.value(env)) return Redacted.value(env)
  const io = yield* Stdio.Stdio
  if (yield* io.stdinIsTerminal) return yield* promptKey('Encryption key')
  const key = yield* io.stdin.pipe(Stream.decodeText(), Stream.splitLines, Stream.runHead)
  if (Option.isNone(key)) return yield* problem('Missing encryption key')
  return key.value
})
const backup = Command.make(
  'backup',
  { out: Argument.String('out').pipe(Argument.optional) },
  Effect.fn('backup')(function* ({ out }) {
    const { dataDir } = yield* directories
    const pass = yield* appKey
    const fs = yield* FileSystem.FileSystem
    if (!(yield* fs.exists(dataDir + '/agent.db'))) return yield* problem('No database to back up')
    yield* Effect.gen(function* () {
      const vault = yield* Vault
      if (!(yield* Effect.isSuccess(vault.unlocked))) yield* vault.unlock(pass)
      if (Option.isNone(out)) return yield* Console.log((yield* upload(dataDir)).key)
      yield* saveSnapshot(dataDir, out.value)
      yield* Console.log('Wrote encrypted backup to ' + out.value)
    }).pipe(Effect.provide(database(dataDir)))
  }),
)
const recover = Command.make(
  'restore',
  { file: Argument.String('file') },
  Effect.fn('recover')(function* ({ file }) {
    const { dataDir } = yield* directories
    yield* lock(dataDir)
    const format = yield* restore(dataDir, file, yield* appKey)
    yield* Console.log(format === 2 ? 'Restored agent.db and extensions' : 'Restored agent.db')
  }, Effect.scoped),
)
const keyPair = Effect.fn('keyPair')(function* (stdin: boolean) {
  if (stdin)
    return yield* (yield* Stdio.Stdio).stdin.pipe(
      Stream.decodeText(),
      Stream.splitLines,
      Stream.take(2),
      Stream.runCollect,
    )
  const current = yield* appKey
  const replacement = yield* promptKey('New encryption key')
  if (replacement !== (yield* promptKey('Confirm new encryption key')))
    return yield* problem('Keys do not match')
  return [current, replacement]
})
const rekey = Command.make(
  'rekey',
  { stdin: Flag.Boolean('stdin') },
  Effect.fn('rekey')(function* ({ stdin }) {
    const { dataDir } = yield* directories
    const [old, next] = yield* keyPair(stdin)
    if (!old || !next) return yield* problem('Both keys are required')
    yield* lock(dataDir)
    const result = yield* Vault.pipe(
      Effect.flatMap(v => v.rekey(old, next)),
      Effect.provide(database(dataDir)),
    )
    yield* Console.log('Re-encrypted ' + result.reencryptedRows + ' values')
  }, Effect.scoped),
)
const service = Command.make('service').pipe(
  Command.withSubcommands([
    Command.make('install', serverOptions, options =>
      directories.pipe(Effect.flatMap(dirs => manageService('install', { ...dirs, ...options }))),
    ),
    Command.make('restart', {}, () => manageService('restart')),
    Command.make('uninstall', {}, () => manageService('uninstall')),
  ]),
)
const supervise = Command.make('launcher', serverOptions, options =>
  directories.pipe(Effect.flatMap(dirs => launcher({ ...dirs, ...options }))),
)
const upgrade = Command.make(
  'update',
  {
    version: Argument.String('version').pipe(Argument.optional),
    channel: Flag.Literals('channel', ['latest', 'stable']).pipe(Flag.withDefault('latest')),
    allowDowngrade: Flag.Boolean('allow-downgrade').pipe(Flag.withDefault(false)),
    noRestart: Flag.Boolean('no-restart').pipe(Flag.withDefault(false)),
  },
  options => directories.pipe(Effect.flatMap(dirs => update(dirs.dataDir, options))),
)
const platform = Layer.mergeAll(BunServices.layer, BunCrypto.layer, BunHttpClient.layer)
root.pipe(
  Command.withSubcommands([server, supervise, upgrade, backup, recover, rekey, service]),
  Command.run({ version }),
  Effect.provide(platform),
  BunRuntime.runMain,
)
