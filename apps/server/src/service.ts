import { ChildProcess } from 'effect/process'
import { Config, Effect, FileSystem, Option, Path, Stream } from 'effect'
import { problem } from '@blob-1/shared'
import { escape } from '@blob-1/shared/encoding'
const run = Effect.fn('Service.run')(function* (bin: string, args: string[]) {
  const child = yield* ChildProcess.make(bin, args, {
    stdin: 'ignore',
    extendEnv: true,
    env: { BLOB_1_APP_KEY: undefined },
  })
  const output = (yield* child.all.pipe(Stream.decodeText(), Stream.runCollect)).join('').trim()
  if ((yield* child.exitCode) !== 0) return yield* problem(bin + ' failed: ' + output)
  return output
}, Effect.scoped)
export const lock = Effect.fn('Service.lock')(function* (dir: string, filename = 'agent.db.lock') {
  const path = dir + '/' + filename
  const darwin = (yield* run('uname', [])) === 'Darwin'
  const flags = darwin ? ['-k', '-t', '0'] : ['-n']
  const proc = yield* ChildProcess.make(
    darwin ? 'lockf' : 'flock',
    [...flags, path, 'sh', '-c', 'echo ready; cat'],
    { extendEnv: true, env: { BLOB_1_APP_KEY: undefined } },
  )
  const line = yield* proc.stdout.pipe(Stream.decodeText(), Stream.splitLines, Stream.runHead)
  if (Option.getOrNull(line) !== 'ready')
    return yield* problem('Cannot lock agent.db. Stop the other instance first.')
})
export interface ServiceOptions {
  dataDir: string
  workspace: string
  skillsDir: string
  web: string
  publicUrl: string
}
const args = (options: ServiceOptions) => [
  process.execPath,
  ...(Bun.isStandaloneExecutable ? [] : ['--no-env-file', Bun.main]),
  '--data-dir',
  options.dataDir,
  '--workspace',
  options.workspace,
  '--skills-dir',
  options.skillsDir,
  'launcher',
  '--web',
  options.web,
  ...(options.publicUrl ? ['--public-url', options.publicUrl] : []),
]
const systemd = (options: ServiceOptions, env: string) => {
  return `[Unit]\nDescription=Blob-1\nAfter=network-online.target\n[Service]\nExecStart=${args(options).map(quote).join(' ')}\nEnvironment=${quote('PATH=' + env)}\nRestart=on-failure\n[Install]\nWantedBy=default.target\n`
}
const launchd = (options: ServiceOptions, env: string) =>
  `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>Label</key><string>ai.blob1.blob-1</string><key>ProgramArguments</key><array>${args(
    options,
  )
    .map(v => '<string>' + escape(v) + '</string>')
    .join(
      '',
    )}</array><key>EnvironmentVariables</key><dict><key>PATH</key><string>${escape(env)}</string></dict><key>RunAtLoad</key><true/><key>KeepAlive</key><true/></dict></plist>`
export const manageService = Effect.fn('Service.manage')(function* (
  action: 'install' | 'uninstall' | 'restart',
  options?: ServiceOptions,
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const home = yield* Config.String('HOME')
  const env = yield* Config.String('PATH')
  const mac = (yield* run('uname', [])) === 'Darwin'
  const file = path.join(
    home,
    mac ? 'Library/LaunchAgents/ai.blob1.blob-1.plist' : '.config/systemd/user/blob-1.service',
  )
  if (options) {
    yield* fs.makeDirectory(path.dirname(file), { recursive: true })
    yield* fs.writeFileString(file, mac ? launchd(options, env) : systemd(options, env), {
      mode: 0o600,
    })
  }
  if (mac) yield* macService(action, file)
  else yield* linuxService(action)
  if (action === 'uninstall') yield* fs.remove(file, { force: true })
})
const macService = Effect.fn('Service.mac')(function* (action: string, file: string) {
  const domain = 'gui/' + (yield* run('id', ['-u']))
  if (action === 'restart')
    return yield* run('launchctl', ['kickstart', '-k', domain + '/ai.blob1.blob-1'])
  return yield* run('launchctl', [action === 'install' ? 'bootstrap' : 'bootout', domain, file])
})
const linuxService = Effect.fn('Service.linux')(function* (action: string) {
  if (action === 'uninstall') return yield* ctl('disable', '--now', 'blob-1.service')
  if (action === 'install') {
    yield* ctl('daemon-reload')
    yield* ctl('enable', 'blob-1.service')
  }
  return yield* ctl('restart', 'blob-1.service')
})

const quote = (s: string) =>
  '"' +
  s.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('%', '%%').replaceAll('$', '$$') +
  '"'

const ctl = (...params: string[]) => run('systemctl', ['--user', ...params])
