import type { GithubSkillPreview, GithubSkillsPreview } from '@blob-1/contracts'
import { useAtomSet } from '@effect/atom-react'
import { Check, Download } from 'lucide-react'
import { type FormEvent, useState } from 'react'

import { FieldError, FieldRow } from '~/components/layout/Page'
import { Button } from '~/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '~/components/ui/dialog'
import { Input } from '~/components/ui/input'
import { cn } from '~/lib/utils'

import { githubImportAtom, githubPreviewAtom } from './skillsState'

const filesLabel = (count: number): string => `${count} ${count === 1 ? 'file' : 'files'}`

/**
 * Splits a pasted `github.com/<owner>/<repo>/(tree|blob)/<ref>/<path...>` URL into
 * the repo URL with its ref and the folder path; `null` when there is no path.
 */
function splitGithubUrl(raw: string) {
  const match =
    /^(https?:\/\/(?:www\.)?github\.com\/[^/\s]+\/[^/\s]+\/(?:tree|blob)\/[^/\s]+)\/(.+)$/.exec(
      raw.trim(),
    )
  if (match === null) return null
  const [, url = '', rest = ''] = match
  const path = rest.replace(/\/+$/, '').replace(/(^|\/)SKILL\.md$/, '')
  return path === '' ? null : { url: url.replace('/blob/', '/tree/'), path }
}

interface GithubImportDialogProps {
  readonly onImported: () => void
}

export function GithubImportDialog(props: GithubImportDialogProps) {
  const runPreviewRpc = useAtomSet(githubPreviewAtom, { mode: 'promise' })
  const runImportRpc = useAtomSet(githubImportAtom, { mode: 'promise' })
  const [open, setOpen] = useState(false)
  const [url, setUrl] = useState('')
  const [path, setPath] = useState('')
  const [preview, setPreview] = useState<GithubSkillsPreview | null>(null)
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const reset = () => {
    setUrl('')
    setPath('')
    setPreview(null)
    setSelected(new Set())
    setError(null)
  }

  const editUrl = (value: string) => {
    const split = splitGithubUrl(value)
    setUrl(split?.url ?? value)
    if (split !== null) setPath(split.path)
    if (error !== null) setError(null)
  }

  const runPreview = (event: FormEvent) => {
    event.preventDefault()
    if (!url.trim() || busy) return
    setBusy(true)
    setError(null)
    runPreviewRpc({ url: url.trim(), path: path.trim() }).then(
      value => {
        setBusy(false)
        setPreview(value)
        setSelected(new Set(value.skills.map(s => s.folder)))
      },
      err => {
        setBusy(false)
        setError(err instanceof Error ? err.message : String(err))
      },
    )
  }

  const toggleSkill = (skill: GithubSkillPreview) => {
    setSelected(prev => {
      const next = new Set(prev)
      if (next.has(skill.folder)) next.delete(skill.folder)
      else next.add(skill.folder)
      return next
    })
    if (error !== null) setError(null)
  }

  const selectableFolders = preview ? preview.skills.map(s => s.folder) : []
  const allSelected =
    selectableFolders.length > 0 && selectableFolders.every(folder => selected.has(folder))

  const toggleAll = () => {
    setSelected(allSelected ? new Set() : new Set(selectableFolders))
    if (error !== null) setError(null)
  }

  const runImport = () => {
    if (!preview || selected.size === 0 || busy) return
    setBusy(true)
    setError(null)
    const folders = preview.skills.filter(s => selected.has(s.folder)).map(s => s.folder)
    runImportRpc({
      repo: preview.repo,
      commit: preview.commit,
      folders,
    }).then(
      () => {
        setBusy(false)
        reset()
        setOpen(false)
        props.onImported()
      },
      err => {
        setBusy(false)
        setError(err instanceof Error ? err.message : String(err))
      },
    )
  }

  return (
    <Dialog
      open={open}
      onOpenChange={next => {
        setOpen(next)
        if (!next) reset()
      }}
    >
      <DialogTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label="Import skills"
            className="px-2"
          >
            <Download />
            <span className="hidden @xs/bar:inline">Import</span>
          </Button>
        }
      />
      <DialogContent className="max-h-[calc(100dvh-4rem)] grid-cols-[minmax(0,1fr)] overflow-y-auto sm:max-w-xl">
        <DialogHeader className="sticky -top-4 z-10 -mx-4 -mt-4 bg-popover px-4 pt-4 pb-1">
          <DialogTitle>Import skills</DialogTitle>
        </DialogHeader>
        {preview === null ? (
          <form noValidate className="space-y-2" onSubmit={runPreview}>
            <FieldRow id="gh-url" label="GitHub URL">
              <Input
                id="gh-url"
                className="font-mono"
                placeholder="https://github.com/owner/repo"
                value={url}
                disabled={busy}
                onChange={e => editUrl(e.target.value)}
              />
            </FieldRow>
            <FieldRow id="gh-path" label="Path">
              <Input
                id="gh-path"
                className="font-mono"
                placeholder="skills"
                value={path}
                disabled={busy}
                onChange={e => {
                  setPath(e.target.value)
                  if (error !== null) setError(null)
                }}
              />
            </FieldRow>
            {error ? <FieldError>{error}</FieldError> : null}
            <DialogFooter className="pt-2">
              <Button type="button" variant="ghost" disabled={busy} onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={busy || !url.trim()}>
                {busy ? 'Finding…' : 'Find skills'}
              </Button>
            </DialogFooter>
          </form>
        ) : (
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-3">
              <p className="min-w-0 truncate text-sm">
                <span className="font-medium">{preview.repo}</span>
                <span className="ml-2 font-mono text-xs text-muted-foreground">
                  {preview.commit.slice(0, 7)}
                </span>
              </p>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={busy || selectableFolders.length === 0}
                onClick={toggleAll}
              >
                {allSelected ? 'Select none' : 'Select all'}
              </Button>
            </div>
            <ul className="-mx-4 divide-y divide-border/60 border-t border-border/60">
              {preview.skills.map(skill => {
                const isChecked = selected.has(skill.folder)
                return (
                  <li key={skill.folder}>
                    <label
                      className={cn(
                        'flex w-full items-center gap-3 px-4 py-2.5 text-left transition-colors',
                        busy
                          ? 'cursor-not-allowed opacity-60'
                          : 'cursor-pointer hover:bg-accent/60',
                      )}
                    >
                      <input
                        type="checkbox"
                        checked={isChecked}
                        disabled={busy}
                        onChange={() => toggleSkill(skill)}
                        className="peer sr-only"
                      />
                      <div className="min-w-0 flex-1 rounded-lg peer-focus-visible:ring-2 peer-focus-visible:ring-ring/50 peer-focus-visible:ring-inset">
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="min-w-0 truncate font-mono text-sm font-medium">
                            {skill.name}
                          </span>
                          <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                            {skill.conflict === null
                              ? null
                              : skill.conflict === 'detected'
                                ? 'Hides detected · '
                                : 'Replaces managed · '}
                            {filesLabel(skill.files)}
                          </span>
                        </div>
                        {skill.description === '' ? null : (
                          <p className="mt-0.5 truncate text-xs text-muted-foreground">
                            {skill.description}
                          </p>
                        )}
                      </div>
                      <span
                        className={cn(
                          'grid size-5 shrink-0 place-items-center rounded-full border transition-colors',
                          isChecked
                            ? 'border-foreground bg-foreground text-background'
                            : 'border-border text-transparent',
                        )}
                      >
                        <Check className="size-3" />
                      </span>
                    </label>
                  </li>
                )
              })}
            </ul>
            {error ? <FieldError>{error}</FieldError> : null}
            <DialogFooter className="sticky -bottom-4 z-10 bg-popover">
              <Button
                type="button"
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  setPreview(null)
                  setError(null)
                }}
              >
                Back
              </Button>
              <Button type="button" disabled={busy || selected.size === 0} onClick={runImport}>
                {busy ? 'Importing…' : `Import ${selected.size}`}
              </Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
