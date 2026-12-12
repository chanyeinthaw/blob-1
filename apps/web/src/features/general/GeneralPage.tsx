import { useAtomRefresh, useAtomSet, useAtomValue } from '@effect/atom-react'
import { MachineState } from '@typeonce/effect-machine-react'
import { Globe, Undo2 } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'

import { ConfirmDialog } from '~/components/ConfirmDialog'
import { EmptyLine, Page, PageError, Section } from '~/components/layout/Page'
import { Button } from '~/components/ui/button'
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxTrigger,
} from '~/components/ui/combobox'
import { Label } from '~/components/ui/label'
import { Switch } from '~/components/ui/switch'
import { Textarea } from '~/components/ui/textarea'
import { MachineAtoms } from '~/lib/runtime'
import { createPersistentMachineContext } from '~/lib/shellMachines'
import { matchCached, useChangeRefresh } from '~/lib/useBackgroundRefresh'

import { GeneralEvents, type GeneralInput, GeneralMachine } from './generalMachine'
import { generalPageAtom } from './generalState'
import { UsageSection } from './UsageSection'

const GeneralOwner = createPersistentMachineContext(
  'general',
  ({ input }: { readonly input: GeneralInput }) => MachineAtoms.make(GeneralMachine, input),
)

const IANA_TIMEZONES: ReadonlyArray<string> = (() => {
  try {
    return Intl.supportedValuesOf('timeZone')
  } catch {
    return ['UTC']
  }
})()

export function GeneralPage() {
  const result = useAtomValue(generalPageAtom)
  const retry = useAtomRefresh(generalPageAtom)
  return matchCached(result, {
    onInitial: () => (
      <Page title="General">
        <EmptyLine>Loading…</EmptyLine>
      </Page>
    ),
    onFailure: failure => (
      <Page title="General">
        <PageError cause={failure.cause} onRetry={retry} />
      </Page>
    ),
    onSuccess: value => (
      <GeneralOwner.Provider input={value}>
        <GeneralContent />
      </GeneralOwner.Provider>
    ),
  })
}

function GeneralContent() {
  const machine = GeneralOwner.useMachine()
  const send = useAtomSet(machine.send)
  const refresh = useCallback(() => send(GeneralEvents.Refresh()), [send])

  useEffect(() => {
    refresh()
  }, [refresh])
  useChangeRefresh('models', refresh)

  return (
    <Page title="General">
      <MachineState machine={machine} path="">
        {({ value }) => (
          <div className="space-y-8">
            <InstructionsSection
              savedText={value.data.instructions.text}
              isDefault={value.data.instructions.isDefault}
              saving={value.saving}
              onSave={text => send(GeneralEvents.SaveInstructions({ text }))}
              onReset={() => send(GeneralEvents.ResetInstructions())}
            />
            <TimezoneSection
              timezone={value.data.timezone}
              saving={value.saving}
              onSelect={timezone => send(GeneralEvents.SetTimezone({ timezone }))}
            />
            <HomeSection
              webHome={value.data.webHome}
              saving={value.saving}
              onToggle={enabled => send(GeneralEvents.SetWebHome({ enabled }))}
            />
            <UsageSection />
          </div>
        )}
      </MachineState>
    </Page>
  )
}

interface InstructionsSectionProps {
  readonly savedText: string
  readonly isDefault: boolean
  readonly saving: boolean
  readonly onSave: (text: string) => void
  readonly onReset: () => void
}

function InstructionsSection(props: InstructionsSectionProps) {
  const [draft, setDraft] = useState<string | null>(null)
  const text = draft ?? props.savedText
  const dirty = draft !== null && draft !== props.savedText

  const commit = () => {
    if (!dirty || props.saving) return
    const next = draft
    setDraft(null)
    props.onSave(next)
  }

  return (
    <Section
      title="Instructions"
      action={
        <div className="flex items-center gap-2">
          {props.saving ? (
            <span className="text-xs text-muted-foreground">Saving…</span>
          ) : dirty ? (
            <Button type="button" size="xs" onClick={commit}>
              Save
            </Button>
          ) : null}
          {props.isDefault ? null : (
            <ConfirmDialog
              tooltip="Reset to default"
              trigger={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label="Reset instructions to default"
                  disabled={props.saving}
                >
                  <Undo2 />
                </Button>
              }
              title="Reset instructions?"
              detail="Replaces your custom instructions with the built-in default."
              confirmLabel="Reset"
              onConfirm={() => {
                setDraft(null)
                props.onReset()
              }}
            />
          )}
        </div>
      }
    >
      <div className="rounded-2xl border border-border bg-card shadow-xs">
        <Textarea
          aria-label="Instructions"
          value={text}
          onChange={e => setDraft(e.target.value)}
          onBlur={commit}
          rows={10}
          className="min-h-48 resize-y border-0 bg-transparent px-4 py-3 font-mono text-xs leading-relaxed shadow-none focus-visible:ring-0"
        />
      </div>
    </Section>
  )
}

interface TimezoneSectionProps {
  readonly timezone: string
  readonly saving: boolean
  readonly onSelect: (timezone: string) => void
}

function TimezoneSection(props: TimezoneSectionProps) {
  const [query, setQuery] = useState('')
  const items = useMemo(() => {
    const q = query.trim().toLowerCase()
    const matches = q ? IANA_TIMEZONES.filter(tz => tz.toLowerCase().includes(q)) : IANA_TIMEZONES
    return matches.slice(0, 80)
  }, [query])

  return (
    <Section title="Timezone">
      <div className="flex flex-col gap-3 rounded-2xl border border-border bg-card px-4 py-3 shadow-xs sm:flex-row sm:items-center sm:justify-between">
        <Label className="text-sm font-normal text-muted-foreground">IANA timezone</Label>
        <Combobox
          value={props.timezone}
          onValueChange={next => {
            if (next) props.onSelect(next)
          }}
        >
          <ComboboxTrigger
            disabled={props.saving}
            render={
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="w-56 justify-between font-normal"
              />
            }
          >
            <span className="flex min-w-0 items-center gap-2">
              <Globe className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate font-mono text-xs">{props.timezone}</span>
            </span>
          </ComboboxTrigger>
          <ComboboxContent align="end" className="w-72">
            <ComboboxInput
              placeholder="Search timezone"
              showTrigger={false}
              value={query}
              onChange={e => setQuery(e.target.value)}
              className="m-1.5"
            />
            <ComboboxList>
              {items.length === 0 ? (
                <ComboboxEmpty>No timezone matches.</ComboboxEmpty>
              ) : (
                items.map(tz => (
                  <ComboboxItem key={tz} value={tz} className="font-mono text-xs">
                    {tz}
                  </ComboboxItem>
                ))
              )}
            </ComboboxList>
          </ComboboxContent>
        </Combobox>
      </div>
    </Section>
  )
}

interface HomeSectionProps {
  readonly webHome: boolean
  readonly saving: boolean
  readonly onToggle: (enabled: boolean) => void
}

function HomeSection(props: HomeSectionProps) {
  return (
    <Section title="Home">
      <div className="flex items-center justify-between gap-4 rounded-2xl border border-border bg-card px-4 py-3 shadow-xs">
        <Label htmlFor="web-home-toggle" className="text-sm font-normal">
          Web chat
        </Label>
        <Switch
          id="web-home-toggle"
          checked={props.webHome}
          disabled={props.saving}
          onCheckedChange={props.onToggle}
        />
      </div>
    </Section>
  )
}
