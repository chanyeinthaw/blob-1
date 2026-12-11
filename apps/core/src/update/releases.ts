import { Clock, Effect, FileSystem, Schema } from 'effect'
import { HttpClient, HttpClientRequest } from 'effect/http'

import { Console } from 'effect'
import {
  installCompletePath,
  ioError,
  launchersFilePath,
  makeUpdateError,
  updateError,
  updateErrorMessage,
  versionBinary,
  versionDir,
  versionsDir,
  type UpdateError,
} from './layout.ts'
import { channelMatches, parseVersion, upgradeAllowed, type Channel } from './version.ts'

const GITHUB_REPO = 'chanyeinthaw/blob-1'

const mirrorBaseUrl = process.env.BLOB_1_RELEASE_BASE_URL
const githubToken = process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN

export const releaseBase = () =>
  mirrorBaseUrl === undefined || mirrorBaseUrl === ''
    ? `https://github.com/${GITHUB_REPO}/releases`
    : mirrorBaseUrl.replace(/\/+$/, '')

type AssetPlatform = 'linux-x64' | 'darwin-arm64'

export const platform = (): AssetPlatform | undefined => {
  if (process.platform === 'linux' && process.arch === 'x64') return 'linux-x64'
  if (process.platform === 'darwin' && process.arch === 'arm64') return 'darwin-arm64'
  return undefined
}

const tarballName = (version: string, target: AssetPlatform) => `blob-1-${version}-${target}.tar.gz`

const githubHeaders = (accept: string) => ({
  accept,
  'user-agent': 'blob-1-updater',
  ...(githubToken === undefined ? {} : { authorization: `Bearer ${githubToken}` }),
})

const fetchBytes = Effect.fnUntraced(function* (
  url: string,
  headers: Record<string, string>,
): Effect.fn.Return<Uint8Array, UpdateError, HttpClient.HttpClient> {
  const client = yield* HttpClient.HttpClient
  const response = yield* client
    .execute(HttpClientRequest.get(url, { headers }))
    .pipe(
      Effect.mapError(error => makeUpdateError(`download ${url}: ${error.message}`, 'download')),
    )
  if (response.status < 200 || response.status >= 300) {
    return yield* updateError(`download ${url}: HTTP ${response.status}`, 'download')
  }
  return yield* response.arrayBuffer.pipe(
    Effect.mapError(error => makeUpdateError(`read ${url}: ${error.message}`, 'download')),
    Effect.map(buffer => new Uint8Array(buffer)),
  )
})

const fetchText = Effect.fnUntraced(function* (
  url: string,
  headers: Record<string, string>,
): Effect.fn.Return<string, UpdateError, HttpClient.HttpClient> {
  const bytes = yield* fetchBytes(url, headers)
  return new TextDecoder().decode(bytes)
})

const GithubAsset = Schema.Struct({
  name: Schema.String,
  browser_download_url: Schema.String,
})

const GithubRelease = Schema.Struct({
  tag_name: Schema.String,
  assets: Schema.Array(GithubAsset),
})

const ReleasesJson = Schema.fromJsonString(Schema.Array(GithubRelease))

interface RemoteRelease {
  readonly tag: string
  readonly version: string
  readonly assets: ReadonlyArray<{ readonly name: string; readonly url: string }>
}

const listRemoteReleases = Effect.fnUntraced(function* (): Effect.fn.Return<
  ReadonlyArray<RemoteRelease>,
  UpdateError,
  HttpClient.HttpClient
> {
  if (mirrorBaseUrl !== undefined && mirrorBaseUrl !== '') {
    const text = yield* fetchText(`${releaseBase()}/releases.json`, {})
    const parsed = yield* Schema.decodeEffect(ReleasesJson)(text).pipe(
      Effect.mapError(error => makeUpdateError(`parse release index: ${error.message}`, 'resolve')),
    )
    return parsed.map(entry => ({
      tag: entry.tag_name,
      version: entry.tag_name.replace(/^v/, ''),
      assets: entry.assets.map(asset => ({ name: asset.name, url: asset.browser_download_url })),
    }))
  }
  const text = yield* fetchText(
    `https://api.github.com/repos/${GITHUB_REPO}/releases?per_page=30`,
    githubHeaders('application/vnd.github+json'),
  )
  const parsed = yield* Schema.decodeEffect(ReleasesJson)(text).pipe(
    Effect.mapError(error => makeUpdateError(`parse release index: ${error.message}`, 'resolve')),
  )
  return parsed.map(entry => ({
    tag: entry.tag_name,
    version: entry.tag_name.replace(/^v/, ''),
    assets: entry.assets.map(asset => ({ name: asset.name, url: asset.browser_download_url })),
  }))
})

export const resolveTarget = Effect.fnUntraced(function* (
  channel: Channel,
): Effect.fn.Return<string, UpdateError, HttpClient.HttpClient> {
  const releases = yield* listRemoteReleases()
  let best: string | undefined
  for (const release of releases) {
    const parsed = yield* Effect.try({
      try: () => parseVersion(release.version),
      catch: () => makeUpdateError('skip', 'resolve'),
    }).pipe(Effect.orElseSucceed(() => undefined))
    if (parsed === undefined) continue
    if (!channelMatches(channel, parsed)) continue
    if (best === undefined || upgradeAllowed(parseVersion(best), parsed, true)) {
      best = release.version
    }
  }
  if (best === undefined) {
    return yield* updateError(`no ${channel} release found`, 'resolve')
  }
  return best
})

export const checksumFile = async (bytes: Uint8Array) => {
  const digest = await crypto.subtle.digest('SHA-256', bytes.slice().buffer as ArrayBuffer)
  return Array.from(new Uint8Array(digest))
    .map(byte => byte.toString(16).padStart(2, '0'))
    .join('')
}

const extractTarball = Effect.fnUntraced(function* (
  tarball: Uint8Array,
  targetDir: string,
): Effect.fn.Return<void, UpdateError, FileSystem.FileSystem> {
  const fs = yield* FileSystem.FileSystem
  const tempFile = `${targetDir}.tar.gz`
  yield* Effect.tryPromise({
    try: async () => {
      await Bun.write(tempFile, tarball)
      const process = Bun.spawn(['tar', '-xzf', tempFile, '-C', targetDir], {
        stdout: 'ignore',
        stderr: 'pipe',
      })
      const exitCode = await process.exited
      if (exitCode !== 0) {
        throw new Error(`tar exited with ${exitCode}`)
      }
    },
    catch: error => makeUpdateError(`extract release: ${updateErrorMessage(error)}`, 'install'),
  }).pipe(
    Effect.ensuring(
      ioError('clean temp tarball')(fs.remove(tempFile, { force: true })).pipe(Effect.ignore),
    ),
  )
})

export const probeVersion = Effect.fnUntraced(function* (
  binaryPath: string,
): Effect.fn.Return<boolean, UpdateError> {
  const outcome = yield* Effect.tryPromise({
    try: async () => {
      const child = Bun.spawn([binaryPath, '--version'], {
        stdout: 'pipe',
        stderr: 'ignore',
        env: { ...process.env, NO_COLOR: '1' },
      })
      const text = await new Response(child.stdout).text()
      const exitCode = await child.exited
      return { exitCode, text }
    },
    catch: error => makeUpdateError(`probe release binary: ${updateErrorMessage(error)}`, 'probe'),
  }).pipe(
    Effect.timeoutOrElse({
      duration: 15_000,
      orElse: () => Effect.succeed(undefined as { exitCode: number; text: string } | undefined),
    }),
  )
  if (outcome === undefined) return false
  return outcome.exitCode === 0 && /\d+\.\d+\.\d+/.test(outcome.text)
})

export const installVersion = Effect.fnUntraced(function* (
  dataDir: string,
  version: string,
): Effect.fn.Return<void, UpdateError, FileSystem.FileSystem | HttpClient.HttpClient> {
  const fs = yield* FileSystem.FileSystem
  const target = platform()
  if (target === undefined) {
    return yield* updateError(`unsupported platform ${process.platform}/${process.arch}`, 'install')
  }
  const complete = yield* fs
    .exists(installCompletePath(dataDir, version))
    .pipe(Effect.orElseSucceed(() => false))
  if (complete) return
  const assetName = tarballName(version, target)
  const releases = yield* listRemoteReleases()
  const release = releases.find(entry => entry.version === version)
  if (release === undefined) {
    return yield* updateError(`release v${version} not found`, 'install')
  }
  const asset = release.assets.find(entry => entry.name === assetName)
  if (asset === undefined) {
    return yield* updateError(`release v${version} has no ${assetName} asset`, 'install')
  }
  const checksumsAsset = release.assets.find(entry => entry.name === 'SHA256SUMS')
  if (checksumsAsset === undefined) {
    return yield* updateError(`release v${version} has no SHA256SUMS asset`, 'install')
  }
  const checksumsText = yield* fetchText(
    checksumsAsset.url,
    githubHeaders('application/octet-stream'),
  )
  const expectedLine = checksumsText
    .split('\n')
    .map(line => line.trim())
    .find(line => line.endsWith(assetName) || line.endsWith(` ${assetName}`))
  if (expectedLine === undefined) {
    return yield* updateError(`SHA256SUMS has no entry for ${assetName}`, 'install')
  }
  const expected = expectedLine.split(/\s+/)[0]
  const tarball = yield* fetchBytes(asset.url, githubHeaders('application/octet-stream'))
  const actual = yield* Effect.tryPromise({
    try: () => checksumFile(tarball),
    catch: () => makeUpdateError('could not hash download', 'install'),
  })
  if (actual !== expected) {
    return yield* updateError(
      `checksum mismatch for ${assetName}: expected ${expected}, got ${actual}`,
      'install',
    )
  }
  const millis = yield* Clock.currentTimeMillis
  const staging = `${versionsDir(dataDir)}/.staging-${process.pid}-${millis}`
  yield* ioError('stage install')(fs.makeDirectory(staging, { recursive: true }))
  yield* extractTarball(tarball, staging).pipe(
    Effect.tapError(() =>
      ioError('clean staging')(fs.remove(staging, { recursive: true, force: true })).pipe(
        Effect.ignore,
      ),
    ),
  )
  const entries = yield* ioError('inspect staging')(fs.readDirectory(staging))
  const root = entries.length === 1 ? `${staging}/${entries[0]}` : staging
  const binary = `${root}/blob-1`
  const binaryExists = yield* fs.exists(binary).pipe(Effect.orElseSucceed(() => false))
  if (!binaryExists) {
    yield* ioError('clean staging')(fs.remove(staging, { recursive: true, force: true })).pipe(
      Effect.ignore,
    )
    return yield* updateError(`tarball does not contain a blob-1 binary`, 'install')
  }
  yield* ioError('chmod binary')(fs.chmod(binary, 0o755))
  const probed = yield* probeVersion(binary)
  if (!probed) {
    yield* ioError('clean staging')(fs.remove(staging, { recursive: true, force: true })).pipe(
      Effect.ignore,
    )
    return yield* updateError('downloaded binary failed its --version probe', 'install')
  }
  yield* ioError('prepare versions dir')(
    fs.makeDirectory(versionsDir(dataDir), { recursive: true }),
  )
  yield* ioError('remove previous install')(
    fs.remove(versionDir(dataDir, version), { recursive: true, force: true }),
  )
  yield* ioError('activate install')(fs.rename(root, versionDir(dataDir, version)))
  yield* ioError('clean staging')(fs.remove(staging, { recursive: true, force: true })).pipe(
    Effect.ignore,
  )
  yield* ioError('write install marker')(
    fs.writeFileString(installCompletePath(dataDir, version), ''),
  )
})

export const pruneVersions = Effect.fnUntraced(function* (
  dataDir: string,
  keep: ReadonlySet<string>,
): Effect.fn.Return<void, UpdateError, FileSystem.FileSystem> {
  const fs = yield* FileSystem.FileSystem
  const entries = yield* fs
    .readDirectory(versionsDir(dataDir))
    .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<string>))
  for (const entry of entries) {
    if (entry.startsWith('.')) continue
    if (keep.has(entry)) continue
    const markerExists = yield* fs
      .exists(installCompletePath(dataDir, entry))
      .pipe(Effect.orElseSucceed(() => false))
    if (!markerExists) continue
    yield* ioError(`prune ${entry}`)(
      fs.remove(`${versionsDir(dataDir)}/${entry}`, { recursive: true, force: true }),
    )
  }
})

const readLink = async (path: string) => {
  try {
    const fsp = await import('node:fs/promises')
    return await fsp.readlink(path)
  } catch {
    return undefined
  }
}

export const cleanupStaging = Effect.fnUntraced(function* (
  dataDir: string,
): Effect.fn.Return<void, never, FileSystem.FileSystem> {
  const fs = yield* FileSystem.FileSystem
  const entries = yield* fs
    .readDirectory(versionsDir(dataDir))
    .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<string>))
  for (const entry of entries) {
    if (!entry.startsWith('.staging-')) continue
    yield* fs
      .remove(`${versionsDir(dataDir)}/${entry}`, { recursive: true, force: true })
      .pipe(Effect.ignore)
  }
})

export const repointLaunchers = Effect.fnUntraced(function* (
  dataDir: string,
  version: string,
): Effect.fn.Return<void, never, FileSystem.FileSystem> {
  const fs = yield* FileSystem.FileSystem
  const text = yield* fs
    .readFileString(launchersFilePath(dataDir))
    .pipe(Effect.orElseSucceed(() => undefined))
  if (text === undefined) return
  const binary = versionBinary(dataDir, version)
  const root = `${versionsDir(dataDir)}/`
  for (const line of text.split('\n')) {
    const launcherPath = line.trim()
    if (launcherPath === '' || !launcherPath.startsWith('/')) continue
    const target = yield* Effect.promise(() => readLink(launcherPath))
    if (target === undefined) continue
    const resolved = target.startsWith('/') ? target : undefined
    if (resolved === undefined || !resolved.startsWith(root)) continue
    yield* fs.remove(launcherPath, { force: true }).pipe(Effect.ignore)
    yield* fs.symlink(binary, launcherPath).pipe(
      Effect.tapError(error =>
        Console.error(`warning: could not repoint ${launcherPath}: ${error.message}`),
      ),
      Effect.ignore,
    )
  }
})

export { versionBinary, versionDir }
