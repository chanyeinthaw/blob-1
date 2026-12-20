import type { DesktopNotificationInput } from '@blob-1/contracts'
import { Context, Effect, Layer } from 'effect'
import * as Electron from 'electron'

export class ElectronNotification extends Context.Service<
  ElectronNotification,
  {
    readonly show: (
      input: DesktopNotificationInput,
      onClick: (url: string) => void,
    ) => Effect.Effect<void>
  }
>()('@blob-1/desktop/electron/ElectronNotification') {
  static readonly layer = Layer.succeed(
    ElectronNotification,
    ElectronNotification.of({
      show: (input, onClick) =>
        Effect.sync(() => {
          if (!Electron.Notification.isSupported()) return
          const notification = new Electron.Notification({
            title: input.title,
            body: input.body,
          })
          notification.on('click', () => {
            onClick(input.url)
          })
          notification.show()
        }),
    }),
  )
}
