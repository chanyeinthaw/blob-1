import * as NodeURL from 'node:url'

import type { Path } from 'effect'

import { compiledExecutable, embeddedAssetPath } from '../executable.ts'

export const PLUGIN_BUNDLE_ENTRY = 'src/run.ts'

const fileUrlPath = (url: URL) => NodeURL.fileURLToPath(url)

export const PLUGIN_HOST_ENTRYPOINT = fileUrlPath(new URL('../../host/host.ts', import.meta.url))
export const PLUGIN_TEMPLATE_DIR = compiledExecutable
  ? embeddedAssetPath('packages/plugin-template')
  : fileUrlPath(new URL('../../../../packages/plugin-template', import.meta.url))

const defaultBuiltinsDir = compiledExecutable
  ? embeddedAssetPath('plugins')
  : fileUrlPath(new URL('../../../../plugins', import.meta.url))

export const pluginBuiltinsDir = (path: Path.Path, configured: string | undefined) =>
  configured === undefined || configured === '' ? defaultBuiltinsDir : path.resolve(configured)

export const pluginNameValid = (name: string) => /^[a-z0-9][a-z0-9._-]{0,63}$/u.test(name)

export const pluginsRoot = (path: Path.Path, dataDir: string) => path.join(dataDir, 'plugins')
const pluginRoot = (path: Path.Path, dataDir: string, plugin: string) =>
  path.join(pluginsRoot(path, dataDir), plugin)
export const pluginVersionDir = (path: Path.Path, dataDir: string, plugin: string, hash: string) =>
  path.join(pluginRoot(path, dataDir, plugin), hash)
export const pluginBundlePath = (path: Path.Path, dataDir: string, plugin: string, hash: string) =>
  path.join(pluginVersionDir(path, dataDir, plugin, hash), 'bundle.js')
export const pluginUiPath = (path: Path.Path, dataDir: string, plugin: string, hash: string) =>
  path.join(pluginVersionDir(path, dataDir, plugin, hash), 'ui.js')
export const pluginDataDir = (path: Path.Path, dataDir: string, plugin: string, agentId: string) =>
  path.join(pluginRoot(path, dataDir, plugin), 'data', agentId)
export const pluginLogPath = (path: Path.Path, dataDir: string, plugin: string, agentId: string) =>
  path.join(pluginRoot(path, dataDir, plugin), 'logs', `${agentId}.log`)
