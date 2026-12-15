import type { BotSkill } from '@blob-1/contracts'
import { useAtomRefresh, useAtomValue } from '@effect/atom-react'
import { FileText, FolderSearch, Package } from 'lucide-react'
import { useState } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'

import { EmptyLine, focusRingClassName, PageError } from '~/components/layout/Page'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '~/components/ui/sheet'
import { matchCached } from '~/lib/useBackgroundRefresh'
import { cn } from '~/lib/utils'

import { skillDetailAtomFor } from './skillsState'

interface SkillDetailSheetProps {
  readonly skill: BotSkill
}

export function SkillDetailSheet(props: SkillDetailSheetProps) {
  const [open, setOpen] = useState(false)
  const { skill } = props
  const managed = skill.source === 'managed'

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger
        render={
          <button
            type="button"
            aria-label={`View ${skill.name}`}
            className={cn('min-w-0 flex-1 cursor-pointer rounded-md text-left', focusRingClassName)}
          />
        }
      >
        <p className="truncate font-mono text-sm font-medium text-foreground">{skill.name}</p>
        <p className="truncate text-xs text-muted-foreground">{skill.description}</p>
      </SheetTrigger>
      <SheetContent className="w-full max-w-[34rem] p-0">
        <SheetHeader className="border-b border-border pr-12">
          <SheetTitle className="flex items-center gap-2 font-mono text-base">
            {managed ? (
              <Package className="size-4 shrink-0 text-foreground" />
            ) : (
              <FolderSearch className="size-4 shrink-0 text-muted-foreground" />
            )}
            <span className="truncate">{skill.name}</span>
          </SheetTitle>
          <SheetDescription>{skill.description}</SheetDescription>
        </SheetHeader>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {open ? <SkillDetailBody name={skill.name} /> : null}
        </div>
      </SheetContent>
    </Sheet>
  )
}

interface SkillDetailBodyProps {
  readonly name: string
}

function SkillDetailBody(props: SkillDetailBodyProps) {
  const atom = skillDetailAtomFor(props.name)
  const result = useAtomValue(atom)
  const retry = useAtomRefresh(atom)

  return matchCached(result, {
    onInitial: () => <EmptyLine>Loading…</EmptyLine>,
    onFailure: failure => <PageError cause={failure.cause} onRetry={retry} />,
    onSuccess: detail => (
      <div className="space-y-5">
        {detail.files.length === 0 ? null : (
          <div>
            <p className="mb-2 text-xs font-medium tracking-wide text-muted-foreground uppercase">
              Bundled files
            </p>
            <ul className="space-y-1">
              {detail.files.map(file => (
                <li
                  key={file}
                  className="flex items-center gap-2 font-mono text-xs text-muted-foreground"
                >
                  <FileText className="size-3.5 shrink-0" />
                  <span className="truncate">{file}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="chat-markdown text-sm">
          <Markdown remarkPlugins={[remarkGfm]}>{detail.content}</Markdown>
        </div>
      </div>
    ),
  })
}
