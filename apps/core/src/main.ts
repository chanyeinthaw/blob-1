import * as NodeOS from 'node:os'
import * as NodeURL from 'node:url'

import { BunRuntime, BunServices } from '@effect/platform-bun'
import { Effect, Option, Path } from 'effect'
import { Command, Flag } from 'effect/cli'

import { CliInputError } from './access/cliInput.ts'
import { runLauncher } from './access/launcher.ts'
import { importCommand } from './import/command.ts'
import { rekeyCommand } from './rekey/command.ts'
import { restoreCommand } from './restore/command.ts'
import { compiledExecutable, embeddedAssetPath, pluginHostSubcommand } from './executable.ts'
import { updateCommand } from './update/command.ts'
import { VERSION } from './version.ts'
import { parsePublicUrl } from './web/publicUrl.ts'

const defaultDistDir = compiledExecutable
  ? embeddedAssetPath('web-dist')
  : NodeURL.fileURLToPath(new URL('../../web/dist/', import.meta.url))
const defaultSkillsDir = `${NodeOS.homedir()}/.agents/skills`
const xdgData = process.env.XDG_DATA_HOME
const defaultDataDir = `${
  xdgData === undefined || xdgData === '' ? `${NodeOS.homedir()}/.local/share` : xdgData
}/blob-1`

const parsePort = (value: string) => {
  if (!/^[0-9]+$/.test(value)) {
    return Effect.fail(new CliInputError({ message: `invalid --web port '${value}'` }))
  }
  const port = Number(value)
  if (port < 1 || port > 65_535) {
    return Effect.fail(new CliInputError({ message: `invalid --web port '${value}'` }))
  }
  return Effect.succeed(port)
}

const parseWeb = (value: string) => {
  const separator = value.lastIndexOf(':')
  const hostname = separator < 0 ? '127.0.0.1' : value.slice(0, separator) || '127.0.0.1'
  const rawPort = separator < 0 ? value : value.slice(separator + 1)
  return Effect.map(parsePort(rawPort), port => ({ hostname, port }))
}

const serveCommand = Command.make(
  'serve',
  {
    dataDir: Flag.String('data-dir').pipe(Flag.withDefault(defaultDataDir)),
    web: Flag.String('web').pipe(Flag.withDefault('127.0.0.1:7878')),
    publicUrl: Flag.optional(Flag.String('public-url')),
    distDir: Flag.String('dist-dir').pipe(Flag.withDefault(defaultDistDir)),
    skillsDir: Flag.String('skills-dir').pipe(Flag.withDefault(defaultSkillsDir)),
    child: Flag.Boolean('child').pipe(Flag.withDefault(false), Flag.withHidden),
  },
  Effect.fn('serveCommand')(function* ({
    child,
    dataDir,
    distDir,
    publicUrl: rawPublicUrl,
    skillsDir,
    web,
  }) {
    const listen = yield* parseWeb(web)
    const path = yield* Path.Path
    const publicUrl = Option.isSome(rawPublicUrl)
      ? yield* parsePublicUrl(rawPublicUrl.value)
      : undefined
    const resolved = {
      dataDir: path.resolve(dataDir),
      distDir: path.resolve(distDir),
      skillsDir: path.resolve(skillsDir),
    }
    if (child) {
      const childRuntime = yield* Effect.promise(() => import('./access/serveChild.ts'))
      return yield* childRuntime.runServeChild({ ...resolved, publicUrl })
    }
    return yield* runLauncher({
      ...resolved,
      hostname: listen.hostname,
      port: listen.port,
      publicUrl,
      entrypoint: compiledExecutable ? undefined : NodeURL.fileURLToPath(import.meta.url),
    })
  }),
).pipe(Command.withDescription('Run the agent web service'))

const cli = Command.make('agent').pipe(
  Command.withSubcommands([
    serveCommand,
    rekeyCommand(defaultDataDir),
    restoreCommand(defaultDataDir),
    importCommand,
    updateCommand(defaultDataDir),
  ]),
)

if (process.argv[2] === pluginHostSubcommand) {
  await import('../host/host.ts')
} else {
  cli.pipe(Command.run({ version: VERSION }), Effect.provide(BunServices.layer), BunRuntime.runMain)
}
