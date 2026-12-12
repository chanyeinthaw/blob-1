import type { BotSkill, BotSkillMode } from '@blob-1/contracts'
import { useAtomRefresh, useAtomSet, useAtomValue } from '@effect/atom-react'
import { MachineState } from '@typeonce/effect-machine-react'
import { FolderSearch, Package, PackagePlus, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'

import { ConfirmDialog } from '~/components/ConfirmDialog'
import { EmptyLine, Page, PageError, tableRowHoverClassName } from '~/components/layout/Page'
import { Button } from '~/components/ui/button'
import { Input } from '~/components/ui/input'
import { Switch } from '~/components/ui/switch'
import { Tooltip, TooltipContent, TooltipTrigger } from '~/components/ui/tooltip'
import { MachineAtoms } from '~/lib/runtime'
import { createPersistentMachineContext } from '~/lib/shellMachines'
import { matchCached, useChangeRefresh } from '~/lib/useBackgroundRefresh'
import { cn } from '~/lib/utils'

import { GithubImportDialog } from './GithubImportDialog'
import { SkillDetailSheet } from './SkillDetailSheet'
import { SkillsEvents, type SkillsInput, SkillsMachine } from './skillsMachine'
import { skillsPageAtom } from './skillsState'

const SkillsOwner = createPersistentMachineContext(
  'skills',
  ({ input }: { readonly input: SkillsInput }) => MachineAtoms.make(SkillsMachine, input),
)

const gridClassName = 'grid grid-cols-[minmax(0,1fr)_56px_56px_56px] items-center gap-x-2'

function flagsFromMode(mode: BotSkillMode) {
  return {
    chat: mode === 'both' || mode === 'chat',
    task: mode === 'both' || mode === 'task',
  }
}

function modeFromFlags(chat: boolean, task: boolean): BotSkillMode {
  if (chat && task) return 'both'
  if (chat) return 'chat'
  if (task) return 'task'
  return 'off'
}

function SkillsHeader() {
  return (
    <div
      className={cn(
        gridClassName,
        'h-10 border-b border-border px-2 text-sm font-medium text-muted-foreground',
      )}
    >
      <span>Skill</span>
      <span className="text-right">Chat</span>
      <span className="text-right">Task</span>
      <span />
    </div>
  )
}

interface SkillRowProps {
  readonly skill: BotSkill
  readonly disabled: boolean
  readonly onModeChange: (mode: BotSkillMode) => void
  readonly onAdopt: () => void
  readonly onRemove: () => void
}

function SkillRow(props: SkillRowProps) {
  const { skill, disabled } = props
  const { chat, task } = flagsFromMode(skill.mode)
  const managed = skill.source === 'managed'

  return (
    <li className={cn(gridClassName, 'min-h-12 px-2 py-2', tableRowHoverClassName)}>
      <div className="flex min-w-0 items-center gap-2.5">
        <Tooltip>
          <TooltipTrigger
            render={
              <span className="flex size-5 shrink-0 items-center justify-center text-muted-foreground" />
            }
          >
            {managed ? (
              <Package className="size-3.5 text-foreground" />
            ) : (
              <FolderSearch className="size-3.5" />
            )}
          </TooltipTrigger>
          <TooltipContent>
            {managed ? 'Managed skill (stored in DB)' : 'Detected skill (in workspace)'}
          </TooltipContent>
        </Tooltip>
        <SkillDetailSheet skill={skill} />
      </div>
      <div className="flex justify-end">
        <Switch
          aria-label={`Chat mode for ${skill.name}`}
          checked={chat}
          disabled={disabled}
          onCheckedChange={next => props.onModeChange(modeFromFlags(next, task))}
        />
      </div>
      <div className="flex justify-end">
        <Switch
          aria-label={`Task mode for ${skill.name}`}
          checked={task}
          disabled={disabled}
          onCheckedChange={next => props.onModeChange(modeFromFlags(chat, next))}
        />
      </div>
      <div className="flex items-center justify-end gap-0.5">
        {managed ? (
          <ConfirmDialog
            tooltip="Remove skill"
            trigger={
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={`Remove ${skill.name}`}
                disabled={disabled}
                className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
              >
                <Trash2 />
              </Button>
            }
            title={`Remove ${skill.name}?`}
            detail="Deletes this managed skill from the database."
            confirmLabel="Remove"
            onConfirm={props.onRemove}
          />
        ) : (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`Adopt ${skill.name}`}
                  disabled={disabled}
                  onClick={props.onAdopt}
                >
                  <PackagePlus />
                </Button>
              }
            />
            <TooltipContent>Adopt into managed DB</TooltipContent>
          </Tooltip>
        )}
      </div>
    </li>
  )
}

export function SkillsPage() {
  const result = useAtomValue(skillsPageAtom)
  const retry = useAtomRefresh(skillsPageAtom)
  return matchCached(result, {
    onInitial: () => (
      <Page title="Skills" width="wide">
        <EmptyLine>Loading…</EmptyLine>
      </Page>
    ),
    onFailure: failure => (
      <Page title="Skills" width="wide">
        <PageError cause={failure.cause} onRetry={retry} />
      </Page>
    ),
    onSuccess: value => (
      <SkillsOwner.Provider input={value}>
        <SkillsContent />
      </SkillsOwner.Provider>
    ),
  })
}

function SkillsContent() {
  const machine = SkillsOwner.useMachine()
  const send = useAtomSet(machine.send)
  const refresh = useCallback(() => send(SkillsEvents.Refresh()), [send])
  const [search, setSearch] = useState('')

  useEffect(() => {
    refresh()
  }, [refresh])
  useChangeRefresh('skills', refresh)

  return (
    <Page
      title="Skills"
      width="wide"
      actions={
        <>
          <Input
            aria-label="Search skills"
            placeholder="Search skills"
            value={search}
            onChange={event => setSearch(event.target.value)}
            className="w-40 md:w-64"
          />
          <GithubImportDialog onImported={refresh} />
        </>
      }
    >
      <MachineState machine={machine} path="">
        {({ value, states }) => {
          const busy = states.Action.state.path !== 'Action.Idle'
          const needle = search.trim().toLowerCase()
          const filtered =
            needle === ''
              ? value.skills
              : value.skills.filter(
                  skill =>
                    skill.name.toLowerCase().includes(needle) ||
                    skill.description.toLowerCase().includes(needle),
                )

          if (value.skills.length === 0) return <EmptyLine>No skills found.</EmptyLine>
          if (filtered.length === 0) return <EmptyLine>No skills match.</EmptyLine>
          return (
            <div>
              <SkillsHeader />
              <ul className="flex flex-col divide-y">
                {filtered.map(skill => (
                  <SkillRow
                    key={skill.name}
                    skill={skill}
                    disabled={busy}
                    onModeChange={mode => send(SkillsEvents.SetMode({ name: skill.name, mode }))}
                    onAdopt={() => send(SkillsEvents.Adopt({ name: skill.name }))}
                    onRemove={() => send(SkillsEvents.Remove({ name: skill.name }))}
                  />
                ))}
              </ul>
            </div>
          )
        }}
      </MachineState>
    </Page>
  )
}
