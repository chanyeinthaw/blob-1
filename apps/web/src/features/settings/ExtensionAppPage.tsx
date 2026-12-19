import { useAtomRefresh, useAtomValue } from '@effect/atom-react'
import { useState } from 'react'

import { EmptyLine, PageError } from '~/components/layout/Page'
import { extensionsPageAtom } from '~/features/extensions/extensionsState'
import { MiniApp } from '~/features/workspace/MiniApp'
import { matchCached } from '~/lib/useBackgroundRefresh'

import { useSettingsTitleOverride } from './SettingsLayout'

interface ExtensionAppPageProps {
  readonly id: string
}

/** Renders an enabled extension's Mini App inside the Settings detail pane. */
export function ExtensionAppPage({ id }: ExtensionAppPageProps) {
  const result = useAtomValue(extensionsPageAtom)
  const retry = useAtomRefresh(extensionsPageAtom)
  const [dynamicTitle, setDynamicTitle] = useState<string | null>(null)
  useSettingsTitleOverride(dynamicTitle)

  return matchCached(result, {
    onInitial: () => (
      <div className="p-6">
        <EmptyLine>Loading…</EmptyLine>
      </div>
    ),
    onFailure: failure => (
      <div className="p-6">
        <PageError cause={failure.cause} onRetry={retry} />
      </div>
    ),
    onSuccess: ({ extensions }) => {
      const extension = extensions.find(ext => ext.id === id)
      if (!extension || !extension.enabled || !extension.app) {
        return (
          <div className="p-6">
            <EmptyLine>This extension UI is unavailable.</EmptyLine>
          </div>
        )
      }
      return (
        <MiniApp
          key={extension.id}
          id={extension.id}
          title={extension.app.title}
          onTitle={setDynamicTitle}
        />
      )
    },
  })
}
