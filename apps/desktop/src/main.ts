import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect, Layer } from 'effect'

import * as DesktopApp from './app/DesktopApp.ts'
import { DesktopPresence } from './app/DesktopPresence.ts'
import { ServerConfigStore } from './app/ServerConfigStore.ts'
import { WebBundleUpdater } from './app/WebBundleUpdater.ts'
import { ElectronApp } from './electron/ElectronApp.ts'
import { ElectronNotification } from './electron/ElectronNotification.ts'
import { ElectronPowerMonitor } from './electron/ElectronPowerMonitor.ts'
import { ElectronProtocol, layerSchemePrivileges } from './electron/ElectronProtocol.ts'
import { ElectronSafeStorage } from './electron/ElectronSafeStorage.ts'
import { ElectronWindow } from './electron/ElectronWindow.ts'
import { DesktopIpc } from './ipc/DesktopIpc.ts'

const ElectronBaseLayer = Layer.mergeAll(
  NodeServices.layer,
  layerSchemePrivileges,
  ElectronApp.layer,
  ElectronSafeStorage.layer,
  ElectronPowerMonitor.layer,
  ElectronNotification.layer,
  ElectronWindow.layer,
  DesktopIpc.layer,
)

const StoreLayer = Layer.mergeAll(
  ElectronProtocol.layer,
  ServerConfigStore.layer,
  DesktopPresence.layer,
).pipe(Layer.provideMerge(ElectronBaseLayer))

const AppLayer = WebBundleUpdater.layer.pipe(Layer.provideMerge(StoreLayer))

NodeRuntime.runMain(DesktopApp.run.pipe(Effect.provide(AppLayer)))
